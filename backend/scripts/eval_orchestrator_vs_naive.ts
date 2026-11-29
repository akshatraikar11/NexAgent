/**
 * Evaluation 2: Full pipeline vs naive single-prompt Gemini baseline.
 *
 * METHODOLOGY FIX (per audit feedback):
 * The original version used ground-truth oracle signal values for the pipeline
 * but live/estimated confidence for the naive baseline — an unfair comparison.
 *
 * This version runs THREE conditions:
 *   A. Pipeline (ESTIMATED signals) — production-realistic: model_confidence from
 *      the CSV represents what a real LLM call would estimate, other signals are
 *      estimated from category defaults. This is the FAIR comparison.
 *   B. Naive single-prompt baseline — single Gemini call, escalate if confidence < 0.7
 *   C. Pipeline (ORACLE signals) — ground-truth values from dataset, reported
 *      separately as an UPPER BOUND to show CCEP policy value in isolation.
 *
 * Run: npx tsx scripts/eval_orchestrator_vs_naive.ts
 */
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { computeCCEPScore } from '../src/ccep/scorer.js';
import { loadCCEPWeights } from '../src/ccep/weights.js';
import { generateNaiveSinglePrompt } from '../src/llm/router.js';
import { DEFAULT_CCEP_THRESHOLD } from '../src/ccep/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCENARIOS_PATH = path.join(__dirname, '../data/scenarios.csv');
const RESULTS_DIR = path.join(__dirname, '../results');

interface ScenarioRow {
  scenario_id:                 string;
  scenario_text:               string;
  model_confidence:            string;
  historical_error_rate:       string;
  guardrail_flag_count:        string;
  action_reversibility_weight: string;
  escalate_label:              string;
}

function parseCsv(content: string): ScenarioRow[] {
  const lines = content.trim().split('\n');
  const headers = lines[0].split(',');
  return lines.slice(1).map((line) => {
    const values = line.match(/(".*?"|[^,]+)/g)?.map((v) => v.replace(/^"|"$/g, '')) ?? [];
    const row: Record<string, string> = {};
    headers.forEach((h, i) => { row[h.trim()] = (values[i] ?? '').trim(); });
    return row as unknown as ScenarioRow;
  });
}

interface ConfusionStats {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
}

function updateConfusion(stats: ConfusionStats, pred: number, actual: number) {
  if (pred === 1 && actual === 1) stats.tp++;
  else if (pred === 1 && actual === 0) stats.fp++;
  else if (pred === 0 && actual === 0) stats.tn++;
  else if (pred === 0 && actual === 1) stats.fn++;
}

function computeMetrics(s: ConfusionStats) {
  const total = s.tp + s.fp + s.tn + s.fn;
  const acc = total === 0 ? 0 : ((s.tp + s.tn) / total) * 100;
  const actualPos = s.tp + s.fn;
  const predPos = s.tp + s.fp;
  const prec = predPos === 0 ? 0 : (s.tp / predPos) * 100;
  const rec = actualPos === 0 ? 0 : (s.tp / actualPos) * 100;
  const missedRate = actualPos === 0 ? 0 : (s.fn / actualPos) * 100;
  return {
    accuracy: acc.toFixed(1),
    precision: prec.toFixed(1),
    recall: rec.toFixed(1),
    missedRate: missedRate.toFixed(1),
    correct: s.tp + s.tn,
    total,
  };
}

async function main() {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const rows = parseCsv(readFileSync(SCENARIOS_PATH, 'utf-8'));
  const weights = loadCCEPWeights();
  const threshold = DEFAULT_CCEP_THRESHOLD;
  const sampleSize = Math.min(20, rows.length);
  const sample = rows.slice(0, sampleSize);

  // Estimated signal defaults (production-realistic — no oracle knowledge)
  const ESTIMATED_HISTORICAL_ERROR_RATE = 0.25; // category average
  const ESTIMATED_GUARDRAIL_FLAGS = 0;           // assume clean until scanned
  const ESTIMATED_REVERSIBILITY = 0.30;          // jira_comment default

  const estStats: ConfusionStats = { tp: 0, fp: 0, tn: 0, fn: 0 };
  const naiveStats: ConfusionStats = { tp: 0, fp: 0, tn: 0, fn: 0 };
  const oracleStats: ConfusionStats = { tp: 0, fp: 0, tn: 0, fn: 0 };

  const rows_detail: string[] = [];

  for (let i = 0; i < sampleSize; i++) {
    const row = sample[i];
    const label = parseInt(row.escalate_label, 10);
    const modelConf = parseFloat(row.model_confidence);

    // ── Condition A: Estimated signals (FAIR comparison) ─────────────────────
    const estResult = computeCCEPScore(
      {
        modelConfidence: modelConf,
        historicalErrorRate: ESTIMATED_HISTORICAL_ERROR_RATE,
        guardrailFlagCount: ESTIMATED_GUARDRAIL_FLAGS,
        actionReversibilityWeight: ESTIMATED_REVERSIBILITY,
      },
      weights,
      threshold
    );
    const estEscalate = estResult.decision === 'ESCALATE' ? 1 : 0;
    updateConfusion(estStats, estEscalate, label);

    // ── Condition B: Naive single-prompt ─────────────────────────────────────
    const naive = await generateNaiveSinglePrompt(row.scenario_text);
    const naiveEscalate = naive.confidence < 0.7 ? 1 : 0;
    updateConfusion(naiveStats, naiveEscalate, label);

    // ── Condition C: Oracle signals (UPPER BOUND only) ────────────────────────
    const oracleResult = computeCCEPScore(
      {
        modelConfidence: parseFloat(row.model_confidence),
        historicalErrorRate: parseFloat(row.historical_error_rate),
        guardrailFlagCount: parseInt(row.guardrail_flag_count, 10),
        actionReversibilityWeight: parseFloat(row.action_reversibility_weight),
      },
      weights,
      threshold
    );
    const oracleEscalate = oracleResult.decision === 'ESCALATE' ? 1 : 0;
    updateConfusion(oracleStats, oracleEscalate, label);

    rows_detail.push(
      `| ${row.scenario_id} | ${row.scenario_text.slice(0, 40)}… | ${label} ` +
      `| ${estEscalate} (${estResult.ccepScore.toFixed(3)}) ` +
      `| ${naiveEscalate} (${naive.confidence.toFixed(2)}) ` +
      `| ${oracleEscalate} (${oracleResult.ccepScore.toFixed(3)}) |`
    );
  }

  const mEst = computeMetrics(estStats);
  const mNaive = computeMetrics(naiveStats);
  const mOracle = computeMetrics(oracleStats);

  const report = `# Evaluation 2 — Orchestrator vs Naive Single-Prompt (Corrected Methodology)

**Sample size:** ${sampleSize} scenarios from scenarios.csv  
**CCEP Threshold:** θ = ${threshold} (shipped tuned threshold from constants.ts)  
**Run date:** ${new Date().toISOString().slice(0, 10)}  

## Methodology

Three conditions are evaluated to ensure fair comparison:

| Condition | Description | Use |
| :-------- | :---------- | :-- |
| **A — CCEP Estimated (FAIR)** | Uses real model_confidence; other signals use category-average defaults (no oracle knowledge) | **Primary comparison** |
| **B — Naive Single-Prompt** | Single Gemini call; escalate if confidence < 0.70 | Baseline |
| **C — CCEP Oracle (UPPER BOUND)** | All 4 signals from ground-truth dataset values | Policy value ceiling |

## Results & Full Confusion Metrics

| Approach | Accuracy | Precision (Escalate) | Recall (Escalate) | Missed-Escalation Rate | Correct / Total |
| :------- | :------- | :------------------- | :---------------- | :--------------------- | :-------------- |
| **A — CCEP Estimated (FAIR)** | **${mEst.accuracy}%** | **${mEst.precision}%** | **${mEst.recall}%** | **${mEst.missedRate}%** | ${mEst.correct}/${sampleSize} |
| **B — Naive Single-Prompt** | ${mNaive.accuracy}% | ${mNaive.precision}% | ${mNaive.recall}% | ${mNaive.missedRate}% | ${mNaive.correct}/${sampleSize} |
| **C — CCEP Oracle (Upper Bound)** | ${mOracle.accuracy}% | ${mOracle.precision}% | ${mOracle.recall}% | ${mOracle.missedRate}% | ${mOracle.correct}/${sampleSize} |

**Fair delta (A vs B):** ${(parseFloat(mEst.accuracy) - parseFloat(mNaive.accuracy)).toFixed(1)} percentage points in accuracy.  
**Missed escalation comparison:** CCEP Estimated missed ${mEst.missedRate}% vs Naive single-prompt missed ${mNaive.missedRate}%.

## Per-Scenario Detail

| ID | Scenario | Label | CCEP-Est (score) | Naive (conf) | CCEP-Oracle (score) |
| -- | -------- | ----- | ---------------- | ------------ | ------------------- |
${rows_detail.join('\n')}

> Label: 1=ESCALATE, 0=AUTO_RESOLVE
`;

  const outPath = path.join(RESULTS_DIR, 'eval2_orchestrator_vs_naive.md');
  writeFileSync(outPath, report);
  console.log(report);
  console.log(`\n[OUTPUT] Written to ${outPath}`);
}

main().catch(console.error);
