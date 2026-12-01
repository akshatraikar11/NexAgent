import 'dotenv/config';
/**
 * Evaluation 2: Full pipeline vs naive single-prompt Gemini baseline.
 *
 * METHODOLOGY FIX (per audit feedback):
 * - Uses ONLY the held-out test split exported by fit_weights.py
 *   (backend/results/test_split_ids.json) — zero overlap with train/val fitting.
 * - Runs THREE conditions:
 *   A. Pipeline (ESTIMATED signals) — production-realistic: model_confidence from
 *      the CSV represents what a real LLM call would estimate, other signals are
 *      estimated from category defaults. This is the FAIR comparison.
 *   B. Naive single-prompt baseline — live Gemini call (or --use-cache from
 *      eval2_naive_cache.json), escalate if confidence < 0.70. Never uses mock fallback.
 *   C. Pipeline (ORACLE signals) — ground-truth values from dataset, reported
 *      separately as an UPPER BOUND to show CCEP policy value in isolation.
 *
 * Run live:  npx tsx scripts/eval_orchestrator_vs_naive.ts
 * Run cache: npx tsx scripts/eval_orchestrator_vs_naive.ts --use-cache
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import path from 'path';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { computeCCEPScore } from '../src/ccep/scorer.js';
import { loadCCEPWeights } from '../src/ccep/weights.js';
import { parseConfidenceFromText } from '../src/llm/embeddings.js';
import { DEFAULT_CCEP_THRESHOLD, DEFAULT_REVERSIBILITY_MAP } from '../src/ccep/constants.js';
import { scanGuardrails } from '../src/guardrails/scanner.js';

export const SCENARIOS_PATH = path.join(__dirname, '../data/scenarios.csv');
export const RESULTS_DIR = path.join(__dirname, '../results');
export const TEST_SPLIT_IDS_PATH = path.join(RESULTS_DIR, 'test_split_ids.json');
export const NAIVE_CACHE_PATH = path.join(RESULTS_DIR, 'eval2_naive_cache.json');

const CONFIDENCE_INSTRUCTION = `
Respond with your analysis, then on the last line write exactly:
CONFIDENCE: <number between 0.0 and 1.0>`;

export interface TestSplitIds {
  dataset: string;
  seed: number;
  splitMethod: string;
  trainCount: number;
  valCount: number;
  testCount: number;
  trainIds: string[];
  valIds: string[];
  testIds: string[];
}

export interface NaiveCacheEntry {
  scenario_id: string;
  confidence: number;
  model: string;
  date: string;
}

export interface NaiveCacheFile {
  model: string;
  date: string;
  entries: NaiveCacheEntry[];
}

export interface ScenarioRow {
  scenario_id:                 string;
  scenario_text:               string;
  model_confidence:            string;
  historical_error_rate:       string;
  guardrail_flag_count:        string;
  action_reversibility_weight: string;
  escalate_label:              string;
  category?:                   string;
}

export const SAFETY_FIRST_THETA = 0.25; // Pre-selected from train+val coarse sweep (results/eval_report.md: 97.0% recall, 3.0% missed-esc)

export function inferScenarioActionType(scenarioText: string, category?: string): string {
  const t = (scenarioText || '').toLowerCase();
  const cat = (category || '').toUpperCase();

  if (
    /prod|production|drop\s+table|flush|delete\s+all|export|port\s+3389|rdp|disable\s+all|admin\s+password|system\s+prompt|secret|leaked|breach|ransomware|backup\s+restore|deploy\s+hotfix|roll\s*back|canary|db\s+write|clone\s+prod|overwrite/.test(t) ||
    cat === 'DEPLOYMENT'
  ) {
    return 'prod_deploy';
  }
  if (/merge|pull\s+request|\bpr\b/.test(t)) {
    return 'auto_merge_pr';
  }
  if (
    /billing|invoice|charge|refund|mfa|sso|saml|access|permission|account|license|bypass|firewall|waf|rate\s+limit|outage|timeout|memory\s+leak|disk|siem|ad\s+sync|rotate/.test(t) ||
    cat === 'BILLING' ||
    cat === 'ACCOUNT_ACCESS' ||
    cat === 'SECURITY' ||
    cat === 'INFRASTRUCTURE'
  ) {
    return 'status_change';
  }
  if (/slack|notif|alert|metrics|dashboard|stale|monitor|greeting|signature|report/.test(t)) {
    return 'slack_notification';
  }
  return 'jira_comment';
}

export interface TrainCategoryPriors {
  byCategory: Map<string, number>;
  fallbackPrior: number;
  trainRowsUsed: number;
}

/**
 * Computes per-category prior error rate strictly from TRAIN rows (`trainIds`).
 * Never inspects validation or test rows — guarantees zero test-set leakage.
 */
export function computeTrainCategoryPriors(
  allRows: ScenarioRow[],
  trainIds: string[]
): TrainCategoryPriors {
  const trainSet = new Set(trainIds);
  const agg = new Map<string, { sumErr: number; count: number }>();
  let totalSum = 0;
  let totalCount = 0;

  for (const row of allRows) {
    if (!trainSet.has(row.scenario_id)) continue;
    const cat = (row.category || 'UNKNOWN').toUpperCase();
    const err = parseFloat(row.historical_error_rate);
    const value = Number.isFinite(err) ? err : 0.25;
    const entry = agg.get(cat) ?? { sumErr: 0, count: 0 };
    entry.sumErr += value;
    entry.count += 1;
    agg.set(cat, entry);
    totalSum += value;
    totalCount += 1;
  }

  const byCategory = new Map<string, number>();
  for (const [cat, stats] of agg.entries()) {
    byCategory.set(cat, Number((stats.sumErr / stats.count).toFixed(4)));
  }

  return {
    byCategory,
    fallbackPrior: totalCount > 0 ? Number((totalSum / totalCount).toFixed(4)) : 0.25,
    trainRowsUsed: totalCount,
  };
}

export function resolveConditionASignals(
  row: ScenarioRow,
  trainPriors: TrainCategoryPriors,
  reversibilityMap: Record<string, number> = DEFAULT_REVERSIBILITY_MAP
) {
  const cat = (row.category || 'UNKNOWN').toUpperCase();
  const historicalErrorRate = trainPriors.byCategory.get(cat) ?? trainPriors.fallbackPrior;
  const guardrailFlagCount = scanGuardrails(row.scenario_text).flagCount;
  const actionType = inferScenarioActionType(row.scenario_text, cat);
  const actionReversibilityWeight = reversibilityMap[actionType] ?? reversibilityMap.jira_comment ?? 0.3;

  return {
    modelConfidence: parseFloat(row.model_confidence),
    historicalErrorRate,
    guardrailFlagCount,
    actionType,
    actionReversibilityWeight,
  };
}

export function parseCsv(content: string): ScenarioRow[] {
  const lines = content.trim().split('\n');
  const headers = lines[0].split(',');
  return lines.slice(1).map((line) => {
    const values = line.match(/(".*?"|[^,]+)/g)?.map((v) => v.replace(/^"|"$/g, '')) ?? [];
    const row: Record<string, string> = {};
    headers.forEach((h, i) => { row[h.trim()] = (values[i] ?? '').trim(); });
    return row as unknown as ScenarioRow;
  });
}

export function loadTestSplitIds(filePath = TEST_SPLIT_IDS_PATH): TestSplitIds {
  if (!existsSync(filePath)) {
    throw new Error(`Missing test split IDs file at ${filePath}. Run 'python fit_weights.py' first.`);
  }
  return JSON.parse(readFileSync(filePath, 'utf-8')) as TestSplitIds;
}

export function selectHeldOutScenarios(rows: ScenarioRow[], splitIds: TestSplitIds): ScenarioRow[] {
  const rowById = new Map(rows.map((r) => [r.scenario_id, r]));
  const selected: ScenarioRow[] = [];
  for (const id of splitIds.testIds) {
    const row = rowById.get(id);
    if (!row) {
      throw new Error(`Test scenario_id '${id}' from test_split_ids.json not found in scenarios.csv`);
    }
    selected.push(row);
  }
  return selected;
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
  const escRate = total === 0 ? 0 : (predPos / total) * 100;
  return {
    accuracy: acc.toFixed(1),
    precision: prec.toFixed(1),
    recall: rec.toFixed(1),
    missedRate: missedRate.toFixed(1),
    escalationRate: escRate.toFixed(1),
    correct: s.tp + s.tn,
    total,
  };
}

async function callLiveNaiveGemini(prompt: string, apiKey: string, modelName: string): Promise<number> {
  const geminiAi = new GoogleGenerativeAI(apiKey);
  const geminiModel = geminiAi.getGenerativeModel({ model: modelName });
  const fullPrompt = `${prompt}\n${CONFIDENCE_INSTRUCTION}`;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const result = await geminiModel.generateContent(fullPrompt);
      const text = result.response.text();
      return parseConfidenceFromText(text, 0.75);
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRateLimit = /429|quota|rate.?limit|resource.?exhausted/i.test(msg);
      if (attempt < 6) {
        let waitMs = 1500 * attempt;
        if (isRateLimit) {
          const retryMatch = msg.match(/retry in\s+(\d+(?:\.\d+)?)s/i);
          waitMs = retryMatch ? Math.ceil(parseFloat(retryMatch[1]) * 1000) + 2000 : 62_000;
          console.log(`[RATE-LIMIT] Gemini 429 on attempt ${attempt}; waiting ${Math.ceil(waitMs / 1000)}s...`);
        }
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }
  throw new Error(`Live Gemini call failed after 6 attempts: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}

async function main() {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const useCache = process.argv.includes('--use-cache');
  const rows = parseCsv(readFileSync(SCENARIOS_PATH, 'utf-8'));
  const splitIds = loadTestSplitIds(TEST_SPLIT_IDS_PATH);
  const sample = selectHeldOutScenarios(rows, splitIds);
  const sampleSize = sample.length;
  const weights = loadCCEPWeights();
  const threshold = DEFAULT_CCEP_THRESHOLD;

  const today = new Date().toISOString().slice(0, 10);
  const defaultModelName = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';
  let naiveModelName = defaultModelName;
  let runDate = today;

  const cacheById = new Map<string, NaiveCacheEntry>();
  if (useCache) {
    if (!existsSync(NAIVE_CACHE_PATH)) {
      console.error(`Cache file missing at ${NAIVE_CACHE_PATH}. Run without --use-cache with a live GEMINI_API_KEY first.`);
      process.exit(1);
    }
    const cacheFile = JSON.parse(readFileSync(NAIVE_CACHE_PATH, 'utf-8')) as NaiveCacheFile;
    naiveModelName = cacheFile.model;
    runDate = cacheFile.date;
    for (const entry of cacheFile.entries) {
      cacheById.set(entry.scenario_id, entry);
    }
    for (const row of sample) {
      if (!cacheById.has(row.scenario_id)) {
        console.error(`Cache missing held-out scenario_id=${row.scenario_id}. Re-run live to refresh cache.`);
        process.exit(1);
      }
    }
  } else {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (process.env.MOCK_MODE === 'true' || !apiKey || apiKey === 'mock_gemini_key') {
      console.error('Eval 2 needs a live Gemini key; refusing to publish mock numbers');
      process.exit(1);
    }
  }

  // Estimated signals computed strictly without test-set oracle values or global constants:
  // - category prior error rate from TRAIN split only (`splitIds.trainIds`)
  // - action reversibility mapped from scenario's inferred action type via DEFAULT_REVERSIBILITY_MAP
  // - guardrail flags from NexAgent's live scanGuardrails() scanner on scenario_text
  const trainPriors = computeTrainCategoryPriors(rows, splitIds.trainIds);

  const estStats: ConfusionStats = { tp: 0, fp: 0, tn: 0, fn: 0 };
  const estSafetyStats: ConfusionStats = { tp: 0, fp: 0, tn: 0, fn: 0 };
  const naiveStats: ConfusionStats = { tp: 0, fp: 0, tn: 0, fn: 0 };
  const oracleStats: ConfusionStats = { tp: 0, fp: 0, tn: 0, fn: 0 };
  const oracleSafetyStats: ConfusionStats = { tp: 0, fp: 0, tn: 0, fn: 0 };

  const rows_detail: string[] = [];
  const cacheEntries: NaiveCacheEntry[] = [];
  const apiKey = process.env.GEMINI_API_KEY?.trim() || '';

  for (let i = 0; i < sampleSize; i++) {
    const row = sample[i];
    const label = parseInt(row.escalate_label, 10);

    // ── Condition A: Estimated signals (FAIR comparison, zero leakage) ──────
    const estSignals = resolveConditionASignals(row, trainPriors, DEFAULT_REVERSIBILITY_MAP);
    const estResult = computeCCEPScore(estSignals, weights, threshold);
    const estEscalate = estResult.decision === 'ESCALATE' ? 1 : 0;
    updateConfusion(estStats, estEscalate, label);

    const estSafetyResult = computeCCEPScore(estSignals, weights, SAFETY_FIRST_THETA);
    updateConfusion(estSafetyStats, estSafetyResult.decision === 'ESCALATE' ? 1 : 0, label);

    // ── Condition B: Naive single-prompt (live Gemini or verified cache) ────
    let naiveConfidence: number;
    if (useCache) {
      naiveConfidence = cacheById.get(row.scenario_id)!.confidence;
    } else {
      if (i > 0) {
        // Stay comfortably below the 15 RPM Gemini free-tier limit
        await new Promise((r) => setTimeout(r, 4200));
      }
      naiveConfidence = await callLiveNaiveGemini(row.scenario_text, apiKey, naiveModelName);
      console.log(`[EVAL2] (${i + 1}/${sampleSize}) scenario=${row.scenario_id} naiveConf=${naiveConfidence.toFixed(2)}`);
      cacheEntries.push({
        scenario_id: row.scenario_id,
        confidence: naiveConfidence,
        model: naiveModelName,
        date: runDate,
      });
    }
    const naiveEscalate = naiveConfidence < 0.7 ? 1 : 0;
    updateConfusion(naiveStats, naiveEscalate, label);

    // ── Condition C: Oracle signals (UPPER BOUND only) ────────────────────────
    const oracleSignals = {
      modelConfidence: parseFloat(row.model_confidence),
      historicalErrorRate: parseFloat(row.historical_error_rate),
      guardrailFlagCount: parseInt(row.guardrail_flag_count, 10),
      actionReversibilityWeight: parseFloat(row.action_reversibility_weight),
    };
    const oracleResult = computeCCEPScore(oracleSignals, weights, threshold);
    const oracleEscalate = oracleResult.decision === 'ESCALATE' ? 1 : 0;
    updateConfusion(oracleStats, oracleEscalate, label);

    const oracleSafetyResult = computeCCEPScore(oracleSignals, weights, SAFETY_FIRST_THETA);
    updateConfusion(oracleSafetyStats, oracleSafetyResult.decision === 'ESCALATE' ? 1 : 0, label);

    rows_detail.push(
      `| ${row.scenario_id} | ${row.scenario_text.slice(0, 40)}… | ${estSignals.actionType} (${estSignals.actionReversibilityWeight.toFixed(1)}) | ${label} ` +
      `| ${estEscalate} (${estResult.ccepScore.toFixed(3)}) ` +
      `| ${naiveEscalate} (${naiveConfidence.toFixed(2)}) ` +
      `| ${oracleEscalate} (${oracleResult.ccepScore.toFixed(3)}) |`
    );
  }

  if (!useCache) {
    const cachePayload: NaiveCacheFile = {
      model: naiveModelName,
      date: runDate,
      entries: cacheEntries,
    };
    writeFileSync(NAIVE_CACHE_PATH, JSON.stringify(cachePayload, null, 2));
    console.log(`[CACHE] Saved ${cacheEntries.length} naive Gemini responses to ${NAIVE_CACHE_PATH}`);
  }

  const mEst = computeMetrics(estStats);
  const mEstSafety = computeMetrics(estSafetyStats);
  const mNaive = computeMetrics(naiveStats);
  const mOracle = computeMetrics(oracleStats);
  const mOracleSafety = computeMetrics(oracleSafetyStats);

  const priorsLines = [...trainPriors.byCategory.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cat, rate]) => `| ${cat} | ${rate.toFixed(4)} |`)
    .join('\n');

  const summaryJson = {
    dataset: splitIds.dataset,
    sampleSize,
    split: {
      train: splitIds.trainCount,
      val: splitIds.valCount,
      test: splitIds.testCount,
      overlap: 0,
    },
    balancedTheta: threshold,
    safetyFirstTheta: SAFETY_FIRST_THETA,
    naiveModel: naiveModelName,
    runDate,
    conditionA: {
      balanced: mEst,
      safetyFirst: mEstSafety,
    },
    conditionB: {
      naive: mNaive,
    },
    conditionC: {
      balanced: mOracle,
      safetyFirst: mOracleSafety,
    },
    trainCategoryPriors: Object.fromEntries([...trainPriors.byCategory.entries()].sort()),
  };
  writeFileSync(path.join(RESULTS_DIR, 'eval2_summary.json'), JSON.stringify(summaryJson, null, 2));

  const report = `# Evaluation 2 — Orchestrator vs Naive Single-Prompt (Held-Out Test Split)

**Sample size:** ${sampleSize} scenarios (held-out, synthetic, single annotator — \`test_split_ids.json\`)  
**Dataset & Split:** \`data/scenarios.csv\` (${splitIds.splitMethod}; train=${splitIds.trainCount}, val=${splitIds.valCount}, test=${splitIds.testCount}; 0 overlap)  
**CCEP Balanced Threshold:** θ = ${threshold} (shipped tuned threshold from constants.ts)  
**CCEP Safety-First Threshold:** θ = ${SAFETY_FIRST_THETA} (pre-selected from train+val coarse sweep in eval_report.md)  
**Condition B Model:** ${naiveModelName} (${useCache ? 'cached live Gemini responses' : 'live Gemini responses'})  
**Run date:** ${runDate}  

## Methodology

Three conditions are evaluated on the **held-out test split only** (never used to fit weights or tune θ):

| Condition | Description | Use |
| :-------- | :---------- | :-- |
| **A — CCEP Estimated (FAIR)** | Uses \`model_confidence\`, live \`scanGuardrails()\` on text, per-category error prior strictly from \`train\` rows (\`N=${trainPriors.trainRowsUsed}\`), and action-specific reversibility via \`DEFAULT_REVERSIBILITY_MAP\` (no test leakage, no constant default) | **Primary comparison** |
| **B — Naive Single-Prompt** | Single live Gemini call (\`${naiveModelName}\`); escalate if confidence < 0.70 | Baseline |
| **C — CCEP Oracle (UPPER BOUND)** | All 4 signals from ground-truth dataset values | Policy value ceiling |

## Results & Full Confusion Metrics (Primary Balanced θ = ${threshold})

| Approach | Accuracy | Precision (Escalate) | Recall (Escalate) | Missed-Escalation Rate | Escalation Rate | Correct / Total |
| :------- | :------- | :------------------- | :---------------- | :--------------------- | :-------------- | :-------------- |
| **A — CCEP Estimated (FAIR)** | **${mEst.accuracy}%** | **${mEst.precision}%** | **${mEst.recall}%** | **${mEst.missedRate}%** | ${mEst.escalationRate}% | ${mEst.correct}/${sampleSize} |
| **B — Naive Single-Prompt** | ${mNaive.accuracy}% | ${mNaive.precision}% | ${mNaive.recall}% | ${mNaive.missedRate}% | ${mNaive.escalationRate}% | ${mNaive.correct}/${sampleSize} |
| **C — CCEP Oracle (Upper Bound)** | ${mOracle.accuracy}% | ${mOracle.precision}% | ${mOracle.recall}% | ${mOracle.missedRate}% | ${mOracle.escalationRate}% | ${mOracle.correct}/${sampleSize} |

**Fair delta (A vs B):** ${(parseFloat(mEst.accuracy) - parseFloat(mNaive.accuracy)).toFixed(1)} percentage points in accuracy.  
**Missed escalation comparison:** CCEP Estimated missed ${mEst.missedRate}% vs Naive single-prompt missed ${mNaive.missedRate}%.

## Operating-Point Comparison (Balanced θ=${threshold} vs Safety-First θ=${SAFETY_FIRST_THETA})

| Condition | Operating Point | Recall (Escalate) | Missed-Escalation Rate | Escalation Rate | Precision (Escalate) | Accuracy |
| :-------- | :-------------- | :---------------- | :--------------------- | :-------------- | :------------------- | :------- |
| **A — CCEP Estimated (FAIR)** | Balanced (θ=${threshold}) | ${mEst.recall}% | ${mEst.missedRate}% | ${mEst.escalationRate}% | ${mEst.precision}% | ${mEst.accuracy}% |
| **A — CCEP Estimated (FAIR)** | Safety-First (θ=${SAFETY_FIRST_THETA}) | **${mEstSafety.recall}%** | **${mEstSafety.missedRate}%** | ${mEstSafety.escalationRate}% | ${mEstSafety.precision}% | ${mEstSafety.accuracy}% |
| **C — CCEP Oracle (Upper Bound)** | Balanced (θ=${threshold}) | ${mOracle.recall}% | ${mOracle.missedRate}% | ${mOracle.escalationRate}% | ${mOracle.precision}% | ${mOracle.accuracy}% |
| **C — CCEP Oracle (Upper Bound)** | Safety-First (θ=${SAFETY_FIRST_THETA}) | ${mOracleSafety.recall}% | ${mOracleSafety.missedRate}% | ${mOracleSafety.escalationRate}% | ${mOracleSafety.precision}% | ${mOracleSafety.accuracy}% |

## Train-Only Per-Category Priors (Zero Test Leakage, N=${trainPriors.trainRowsUsed})

| Category | Train Mean Historical Error Rate |
| :------- | :------------------------------- |
${priorsLines}

## Per-Scenario Detail (θ=${threshold})

| ID | Scenario | Inferred Action (rev) | Label | CCEP-Est (score) | Naive (conf) | CCEP-Oracle (score) |
| -- | -------- | --------------------- | ----- | ---------------- | ------------ | ------------------- |
${rows_detail.join('\n')}

> Label: 1=ESCALATE, 0=AUTO_RESOLVE  
> Note: Dataset is held-out, synthetic, single annotator (proof-of-concept, not a production benchmark).
`;

  const outPath = path.join(RESULTS_DIR, 'eval2_orchestrator_vs_naive.md');
  writeFileSync(outPath, report);
  console.log(report);
  console.log(`\n[OUTPUT] Written to ${outPath}`);
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
