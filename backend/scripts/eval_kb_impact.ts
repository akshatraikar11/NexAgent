/**
 * Evaluation 3: KB Self-Learning Impact (Illustrative Simulation).
 * Simulates auto-resolution rate with and without verified KB matches under a fixed threshold (0.82).
 * Run: npx tsx scripts/eval_kb_impact.ts
 */
import { writeFileSync, mkdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.join(__dirname, '../results');

export const EVAL3_THRESHOLD = 0.82;
export const EVAL3_KB_BOOST = 0.15;

// Simulated ticket scenarios:
// `hasKbMatch` indicates a repeat category where verified KB ingestion supplies a prior fix.
const TICKET_SAMPLES = [
  { title: 'VPN password reset', preKbConfidence: 0.92, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'VPN password reset duplicate', preKbConfidence: 0.95, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'Billing double charge', preKbConfidence: 0.55, canMatchVerifiedKbAfterIngestion: false, autoResolvable: false },
  { title: 'Laptop screen flickering', preKbConfidence: 0.88, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'Database timeout prod', preKbConfidence: 0.35, canMatchVerifiedKbAfterIngestion: false, autoResolvable: false },
  { title: 'Email not syncing', preKbConfidence: 0.72, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'Email not syncing repeat', preKbConfidence: 0.91, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'Printer offline', preKbConfidence: 0.87, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'SSO login failure', preKbConfidence: 0.48, canMatchVerifiedKbAfterIngestion: false, autoResolvable: false },
  { title: 'SSO login failure repeat', preKbConfidence: 0.90, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'Software install request', preKbConfidence: 0.85, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'Data breach report', preKbConfidence: 0.20, canMatchVerifiedKbAfterIngestion: false, autoResolvable: false },
  { title: 'WiFi connectivity issue', preKbConfidence: 0.78, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'WiFi connectivity repeat', preKbConfidence: 0.93, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'Payroll access denied', preKbConfidence: 0.42, canMatchVerifiedKbAfterIngestion: false, autoResolvable: false },
  { title: 'MFA reset request', preKbConfidence: 0.89, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'License renewal', preKbConfidence: 0.80, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'License renewal repeat', preKbConfidence: 0.94, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
  { title: 'API key rotation', preKbConfidence: 0.60, canMatchVerifiedKbAfterIngestion: false, autoResolvable: false },
  { title: 'Onboarding new hire', preKbConfidence: 0.86, canMatchVerifiedKbAfterIngestion: true, autoResolvable: true },
];

function simulateAutoResolve(ticket: typeof TICKET_SAMPLES[0], kbEnabled: boolean): boolean {
  let confidence = ticket.preKbConfidence;
  if (kbEnabled && ticket.canMatchVerifiedKbAfterIngestion) {
    confidence = Math.min(0.98, confidence + EVAL3_KB_BOOST);
  }
  // Hold the confidence bar strictly constant at 0.82 across both phases
  return confidence >= EVAL3_THRESHOLD && ticket.autoResolvable;
}

function main() {
  mkdirSync(RESULTS_DIR, { recursive: true });

  const beforeCount = TICKET_SAMPLES.filter((t) => simulateAutoResolve(t, false)).length;
  const afterCount = TICKET_SAMPLES.filter((t) => simulateAutoResolve(t, true)).length;
  const total = TICKET_SAMPLES.length;

  const beforeRate = Number(((beforeCount / total) * 100).toFixed(1));
  const afterRate = Number(((afterCount / total) * 100).toFixed(1));
  const lift = Number((afterRate - beforeRate).toFixed(1));

  const jsonPayload = {
    kind: 'illustrative simulation',
    simulation: true,
    note: 'Parameterised illustrative simulation holding confidence threshold constant at 0.82 with +0.15 KB match boost — not measured longitudinal production telemetry.',
    threshold: EVAL3_THRESHOLD,
    kbBoost: EVAL3_KB_BOOST,
    totalScenarios: total,
    before: {
      resolvedCount: beforeCount,
      ratePercent: beforeRate,
    },
    after: {
      resolvedCount: afterCount,
      ratePercent: afterRate,
    },
    liftPercentagePoints: lift,
  };

  const jsonPath = path.join(RESULTS_DIR, 'eval3_kb_impact.json');
  writeFileSync(jsonPath, JSON.stringify(jsonPayload, null, 2));

  const report = `# Evaluation 3 — KB Self-Learning Impact (Illustrative Simulation)

**Kind:** \`illustrative simulation\` (not measured longitudinal telemetry)  
**Method:** Parameterised simulation across ${total} ticket scenarios holding the confidence threshold strictly constant at **\`threshold = ${EVAL3_THRESHOLD}\`** before vs after verified KB ingestion (+${EVAL3_KB_BOOST} confidence boost when a verified KB solution matches).

> **Illustrative Simulation Disclaimer:** The +${lift.toFixed(1)}pp lift reflects a parameterised +${EVAL3_KB_BOOST} confidence boost on verified KB matches under a constant \`${EVAL3_THRESHOLD}\` threshold to illustrate the SECI feedback mechanism, rather than longitudinal production data.

| Phase | Threshold | Auto-Resolved | Rate |
| :---- | :-------- | :------------ | :--- |
| Before KB ingestion | ${EVAL3_THRESHOLD} | ${beforeCount}/${total} | ${beforeRate.toFixed(1)}% |
| After KB ingestion (illustrative simulation) | ${EVAL3_THRESHOLD} | ${afterCount}/${total} | ${afterRate.toFixed(1)}% |

**Lift:** +${lift.toFixed(1)} percentage points at constant threshold ${EVAL3_THRESHOLD}.

### Interpretation

KB self-learning ingests only non-overridden auto-resolutions (quality gate: CCEP selected AUTO_RESOLVE and zero operator overrides within the review window).
Routine repeat tickets matching verified KB entries cross the fixed \`${EVAL3_THRESHOLD}\` bar, while high-risk items (billing disputes, security incidents, production DB outages) remain escalated.
`;

  const outPath = path.join(RESULTS_DIR, 'eval3_kb_impact.md');
  writeFileSync(outPath, report);
  console.log(report);
  console.log(`\n[OUTPUT] Written to ${outPath} and ${jsonPath}`);
}

main();
