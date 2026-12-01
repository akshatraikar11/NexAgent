/**
 * simulate_traffic.ts — Realistic mixed traffic generator
 *
 * Sends a configurable steady stream of tickets, alerts, and PRs through
 * the queue so the dashboard shows live queue depth, decisions, and auto-resolve
 * rate. Reports throughput, p50/p95/p99 latency, and an estimated
 * engineer-hours-saved metric (clearly labelled as an assumption).
 *
 * Usage:
 *   npx tsx scripts/simulate_traffic.ts [--rate=10] [--duration=60] [--workers=2]
 *
 * Defaults: 10 pipelines/min, 60 seconds, 2 parallel workers.
 * Requires the backend server running on PORT (default 3001) with MOCK_MODE=true.
 */
process.env.MOCK_MODE = 'true';

import { readFileSync, existsSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Parse args
const args = process.argv.slice(2);
const getArg = (name: string, def: number) => {
  const a = args.find(a => a.startsWith(`--${name}=`));
  return a ? parseInt(a.split('=')[1], 10) : def;
};
const RATE_PER_MIN = getArg('rate', 10);
const DURATION_S = getArg('duration', 60);
const WORKERS = getArg('workers', 2);
const INTERVAL_MS = Math.round(60_000 / RATE_PER_MIN);
const PORT = process.env.PORT || '3001';
const BASE = `http://localhost:${PORT}`;

// ASSUMPTION: average IT ticket takes 15 engineer-minutes without automation.
// Auto-resolved tickets save those minutes; escalated tickets save 5 minutes
// (triage is automated even if human resolves). Clearly labelled as assumption.
const MINS_SAVED_AUTO = 15;
const MINS_SAVED_ESC = 5;

type PipelineType = 'TICKET_TRIAGE' | 'INCIDENT_RESPONSE' | 'CI_TRIAGE' | 'BUILD_DEPLOY' | 'MERGEGATE';

const SCENARIO_MIX: Array<{ type: PipelineType; weight: number; payload: Record<string, unknown> }> = [
  { type: 'TICKET_TRIAGE',    weight: 40, payload: { externalTicketId: 'JIRA-101', actionType: 'jira_comment' } },
  { type: 'TICKET_TRIAGE',    weight: 20, payload: { externalTicketId: 'JIRA-102', actionType: 'status_change' } },
  { type: 'INCIDENT_RESPONSE',weight: 15, payload: { alertId: 'INC-7702', actionType: 'slack_notification' } },
  { type: 'CI_TRIAGE',        weight: 10, payload: { metadata: { ciRunId: 'RUN-1002' }, actionType: 'status_change' } },
  { type: 'BUILD_DEPLOY',     weight: 10, payload: { metadata: { buildId: 'BUILD-501' }, actionType: 'status_change' } },
  { type: 'MERGEGATE',        weight:  5, payload: { metadata: { prNumber: '42' }, actionType: 'auto_merge_pr' } },
];

// Weighted random pick
function pickScenario() {
  const total = SCENARIO_MIX.reduce((s, x) => s + x.weight, 0);
  let r = Math.random() * total;
  for (const s of SCENARIO_MIX) { r -= s.weight; if (r <= 0) return s; }
  return SCENARIO_MIX[0];
}

async function getToken(): Promise<string> {
  const r = await fetch(`${BASE}/auth/dev-session`, { method: 'POST' });
  if (r.ok) {
    const j = await r.json() as { token?: string };
    if (j.token) return j.token;
  }
  // Fall back: direct login with seeded admin
  const lr = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@nexagent.local', password: process.env.ADMIN_PASSWORD || 'Admin123!nexagent' }),
  });
  if (lr.ok) {
    const j = await lr.json() as { token?: string };
    if (j.token) return j.token;
  }
  throw new Error('Could not obtain auth token. Ensure ALLOW_DEV_SESSION=true or ADMIN_PASSWORD is set.');
}

async function runOne(token: string, seq: number): Promise<{ decision: string; latencyMs: number }> {
  const scenario = pickScenario();
  const t0 = Date.now();
  const body = {
    pipelineType: scenario.type,
    ticketTitle: `Simulated ticket ${seq}`,
    ticketDescription: `Simulated description for load test run ${seq}`,
    ...scenario.payload,
  };
  const runRes = await fetch(`${BASE}/pipelines/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  if (!runRes.ok) return { decision: 'ERROR', latencyMs: Date.now() - t0 };

  const { runId } = await runRes.json() as { runId: string };

  // Poll for completion (max 10s)
  let decision = 'PENDING';
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 500));
    try {
      const poll = await fetch(`${BASE}/pipelines/${runId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (poll.ok) {
        const j = await poll.json() as { decision?: string; status?: string };
        if (j.decision && j.decision !== 'PENDING') { decision = j.decision; break; }
        if (j.status === 'COMPLETED' || j.status === 'FAILED') break;
      }
    } catch { break; }
  }
  return { decision, latencyMs: Date.now() - t0 };
}

async function main() {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`  NEXAGENT TRAFFIC SIMULATOR`);
  console.log(`  Rate: ${RATE_PER_MIN}/min  Duration: ${DURATION_S}s  Workers: ${WORKERS}`);
  console.log(`  Target: ${BASE}`);
  console.log(`${'='.repeat(60)}\n`);

  // Check server reachable
  try {
    const h = await fetch(`${BASE}/health/live`, { signal: AbortSignal.timeout(3000) });
    if (!h.ok) throw new Error(`${h.status}`);
    console.log('  Server: UP\n');
  } catch (e) {
    console.error(`  ERROR: Server not reachable at ${BASE}: ${e}`);
    console.error(`  Start the backend first: cd backend && npm run dev`);
    process.exit(1);
  }

  let token: string;
  try {
    token = await getToken();
    console.log('  Auth: OK\n');
  } catch (e) {
    console.error(`  Auth failed: ${e}`);
    process.exit(1);
  }

  const latencies: number[] = [];
  const decisions: Record<string, number> = {};
  let sent = 0, errors = 0;
  const startMs = Date.now();
  const endMs = startMs + DURATION_S * 1000;

  // Worker loop
  async function worker() {
    while (Date.now() < endMs) {
      const seq = ++sent;
      try {
        const { decision, latencyMs } = await runOne(token, seq);
        latencies.push(latencyMs);
        decisions[decision] = (decisions[decision] ?? 0) + 1;
        if (seq % 10 === 0) {
          const elapsed = ((Date.now() - startMs) / 1000).toFixed(0);
          const autoRate = ((decisions['AUTO_RESOLVE'] ?? 0) / latencies.length * 100).toFixed(0);
          process.stdout.write(`  [${elapsed}s] sent=${seq} errors=${errors} auto=${autoRate}%\n`);
        }
      } catch { errors++; }
      await new Promise(r => setTimeout(r, INTERVAL_MS * WORKERS));
    }
  }

  await Promise.all(Array.from({ length: WORKERS }, () => worker()));

  if (!latencies.length) { console.error('No completions recorded'); process.exit(1); }

  latencies.sort((a, b) => a - b);
  const p = (pct: number) => latencies[Math.floor(latencies.length * pct / 100)];
  const totalAuto = decisions['AUTO_RESOLVE'] ?? 0;
  const totalEsc  = (decisions['ESCALATE'] ?? 0) + (decisions['AUTO_RESOLVE_FAILED_VERIFICATION'] ?? 0);
  const totalRuns = latencies.length;
  const throughput = totalRuns / (DURATION_S / 60);

  // Estimated savings (clearly labelled as assumption)
  const minsSaved = totalAuto * MINS_SAVED_AUTO + totalEsc * MINS_SAVED_ESC;
  const hoursSaved = (minsSaved / 60).toFixed(1);

  console.log(`\n${'─'.repeat(60)}`);
  console.log(`  RESULTS`);
  console.log(`  Total pipeline runs:  ${totalRuns} (${errors} errors)`);
  console.log(`  Throughput:           ${throughput.toFixed(1)} runs/min`);
  console.log(`  Latency p50/p95/p99:  ${p(50)}ms / ${p(95)}ms / ${p(99)}ms`);
  console.log(`  Auto-resolved:        ${totalAuto} (${(totalAuto/totalRuns*100).toFixed(1)}%)`);
  console.log(`  Escalated:            ${totalEsc} (${(totalEsc/totalRuns*100).toFixed(1)}%)`);
  console.log(`  Decisions:            ${JSON.stringify(decisions)}`);
  console.log(`\n  [ASSUMPTION] Engineer-time saved: ~${hoursSaved}h`);
  console.log(`    (Assumes ${MINS_SAVED_AUTO}min/auto-resolved ticket, ${MINS_SAVED_ESC}min/escalated ticket for triage.`);
  console.log(`    Not measured; replace with real org data.)`);
  console.log(`${'─'.repeat(60)}`);

  const report = {
    config: { rate_per_min: RATE_PER_MIN, duration_s: DURATION_S, workers: WORKERS, target: BASE },
    results: {
      total_runs: totalRuns,
      errors,
      throughput_per_min: Math.round(throughput * 10) / 10,
      latency_ms: { p50: p(50), p95: p(95), p99: p(99), mean: Math.round(latencies.reduce((a,b)=>a+b,0)/latencies.length) },
      decisions,
      auto_resolve_rate: Math.round(totalAuto/totalRuns*1000)/1000,
    },
    assumptions: {
      engineer_minutes_saved: minsSaved,
      engineer_hours_saved: parseFloat(hoursSaved),
      basis: `${MINS_SAVED_AUTO}min per auto-resolved ticket, ${MINS_SAVED_ESC}min per escalated ticket (triage savings). Not measured; clearly labelled as assumption.`,
    },
  };

  const outPath = path.join(__dirname, '..', 'results', 'traffic_sim_report.json');
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\n  Saved to ${outPath}`);
}

main().catch(e => { console.error(e); process.exit(1); });
