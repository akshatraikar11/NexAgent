/**
 * replay_historical.ts — Shadow-mode replay of historical tickets
 *
 * Takes a CSV of historical tickets (user-supplied or the real_scenarios.csv),
 * runs each through the TICKET_TRIAGE pipeline in shadow mode (no side effects),
 * then prints an agreement report comparing CCEP decisions to human labels.
 *
 * Usage:
 *   npx tsx scripts/replay_historical.ts [path/to/tickets.csv]
 *
 * CSV must have columns: scenario_id, scenario_text, escalate_label
 * Optional: category, action_type, action_reversibility_weight
 *
 * If no file is provided, uses data/real_scenarios.csv (2000 real IT tickets).
 *
 * Output: results/shadow_replay_report.json + printed table
 */
process.env.MOCK_MODE = 'true';
process.env.EXECUTION_MODE = 'shadow';

import { readFileSync, existsSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parse as csvParse } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.join(__dirname, '..', 'results');

// Minimal CSV parser (no dep required)
function parseCSV(content: string): Record<string, string>[] {
  const lines = content.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));
  return lines.slice(1).map(line => {
    const cols: string[] = [];
    let cur = '', inQ = false;
    for (const ch of line) {
      if (ch === '"') { inQ = !inQ; continue; }
      if (ch === ',' && !inQ) { cols.push(cur); cur = ''; continue; }
      cur += ch;
    }
    cols.push(cur);
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => { obj[h] = (cols[i] ?? '').trim(); });
    return obj;
  });
}

async function main() {
  const csvArg = process.argv[2];
  const defaultCsv = path.join(__dirname, '..', 'data', 'real_scenarios.csv');
  const csvPath = csvArg ? path.resolve(csvArg) : defaultCsv;

  if (!existsSync(csvPath)) {
    console.error(`\nUsage: npx tsx scripts/replay_historical.ts [path/to/tickets.csv]`);
    console.error(`\nCSV columns required: scenario_id, scenario_text, escalate_label`);
    console.error(`Optional: category, action_type, action_reversibility_weight`);
    console.error(`\nExample with real data: npx tsx scripts/replay_historical.ts data/real_scenarios.csv`);
    console.error(`\nNo file found at: ${csvPath}`);
    process.exit(1);
  }

  const rows = parseCSV(readFileSync(csvPath, 'utf-8'));
  if (!rows.length) { console.error('No rows found'); process.exit(1); }

  // Validate required columns
  const required = ['scenario_id', 'scenario_text', 'escalate_label'];
  const missing = required.filter(c => !(c in rows[0]));
  if (missing.length) {
    console.error(`Missing columns: ${missing.join(', ')}`);
    console.error(`Found columns: ${Object.keys(rows[0]).join(', ')}`);
    process.exit(1);
  }

  const { runPipeline } = await import('../src/orchestrator/runner.js');
  const { getPipelineSteps } = await import('../src/orchestrator/registry.js');
  const { buildInitialContext } = await import('../src/orchestrator/build-context.js');
  const { prisma, isDatabaseConnected } = await import('../src/db/client.js');

  const steps = getPipelineSteps('TICKET_TRIAGE');
  const limit = Math.min(rows.length, 500); // cap at 500 for speed

  console.log(`\n${'='.repeat(60)}`);
  console.log(`  NEXAGENT SHADOW REPLAY — ${limit} tickets`);
  console.log(`  Source: ${path.basename(csvPath)}`);
  console.log(`  Mode: SHADOW (no side effects)`);
  console.log(`${'='.repeat(60)}\n`);

  // Create PipelineRun rows in bulk if DB is up
  const dbUp = await isDatabaseConnected();

  let tp = 0, fp = 0, fn = 0, tn = 0;
  const results: Array<{
    id: string; text_preview: string; human: number;
    ccep_decision: string; ccep_score: number; threshold: number; agree: boolean;
  }> = [];

  const createdRunIds: string[] = [];

  for (let i = 0; i < limit; i++) {
    const row = rows[i];
    const humanLabel = parseInt(row.escalate_label ?? '0', 10);
    const runId = `shadow-${row.scenario_id ?? i}-${Date.now()}`;

    if (dbUp) {
      try {
        await prisma.pipelineRun.create({ data: { id: runId, type: 'TICKET_TRIAGE', status: 'PENDING', context: {} } });
        createdRunIds.push(runId);
      } catch { /* ignore */ }
    }

    const ctx = buildInitialContext('TICKET_TRIAGE', {
      runId,
      ticketTitle: row.scenario_text?.slice(0, 80) ?? `Ticket ${row.scenario_id}`,
      ticketDescription: row.scenario_text ?? '',
      category: row.category || 'IT_SUPPORT',
      actionType: row.action_type || 'jira_comment',
    });

    const final = await runPipeline(steps, ctx, { backoffBaseMs: 1 });

    const ccepEsc = final.decision === 'ESCALATE' ? 1 : 0;
    const agree = ccepEsc === humanLabel;
    if (humanLabel === 1 && ccepEsc === 1) tp++;
    else if (humanLabel === 0 && ccepEsc === 1) fp++;
    else if (humanLabel === 1 && ccepEsc === 0) fn++;
    else tn++;

    results.push({
      id: row.scenario_id ?? String(i),
      text_preview: (row.scenario_text ?? '').slice(0, 60),
      human: humanLabel,
      ccep_decision: final.decision,
      ccep_score: Math.round(final.ccepScore * 1000) / 1000,
      threshold: final.threshold ?? 0.32,
      agree,
    });

    if ((i + 1) % 50 === 0) {
      process.stdout.write(`  [${i + 1}/${limit}] tp=${tp} fp=${fp} fn=${fn} tn=${tn}\n`);
    }
  }

  // Cleanup DB rows
  if (dbUp && createdRunIds.length) {
    try {
      await prisma.decision.deleteMany({ where: { pipelineRunId: { in: createdRunIds } } });
      await prisma.stepLog.deleteMany({ where: { pipelineRunId: { in: createdRunIds } } });
      await prisma.pipelineRun.deleteMany({ where: { id: { in: createdRunIds } } });
    } catch { /* non-fatal */ }
  }

  const n = results.length;
  const acc = (tp + tn) / n;
  const prec = tp / (tp + fp) || 0;
  const rec = tp / (tp + fn) || 0;
  const f1 = 2 * prec * rec / (prec + rec) || 0;
  const missedEsc = fn / (tp + fn) || 0;
  const agreements = results.filter(r => r.agree).length;

  console.log(`\n${'─'.repeat(60)}`);
  console.log(`  RESULTS (n=${n})`);
  console.log(`  Agreement rate: ${(agreements / n * 100).toFixed(1)}% (${agreements}/${n})`);
  console.log(`  Accuracy:  ${(acc * 100).toFixed(1)}%`);
  console.log(`  Precision: ${(prec * 100).toFixed(1)}%`);
  console.log(`  Recall:    ${(rec * 100).toFixed(1)}%`);
  console.log(`  F1:        ${f1.toFixed(3)}`);
  console.log(`  Missed escalations: ${(missedEsc * 100).toFixed(1)}% (${fn}/${tp + fn})`);
  console.log(`${'─'.repeat(60)}`);

  // Sample disagreements
  const disagreements = results.filter(r => !r.agree).slice(0, 5);
  if (disagreements.length) {
    console.log(`\n  Sample disagreements:`);
    for (const d of disagreements) {
      console.log(`    [${d.id}] human=${d.human} ccep=${d.ccep_decision}(${d.ccep_score}) "${d.text_preview}..."`);
    }
  }

  const report = {
    source: path.basename(csvPath),
    n_tickets: n,
    agreement_rate: Math.round(agreements / n * 1000) / 1000,
    accuracy: Math.round(acc * 1000) / 1000,
    precision: Math.round(prec * 1000) / 1000,
    recall: Math.round(rec * 1000) / 1000,
    f1: Math.round(f1 * 1000) / 1000,
    missed_escalation_rate: Math.round(missedEsc * 1000) / 1000,
    tp, fp, fn, tn,
    note: 'Shadow mode: CCEP decisions computed but no Jira/Slack side effects executed.',
  };

  const outPath = path.join(RESULTS_DIR, 'shadow_replay_report.json');
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\n  Saved to ${outPath}`);

  await prisma.$disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });
