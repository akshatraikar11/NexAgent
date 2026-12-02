/**
 * gen-metrics.ts — Single Source of Truth Generator for docs/METRICS.md
 *
 * Reads datasets, split IDs, fitted weights, evaluation outputs, frontend route tree,
 * and live Vitest JSON results to write `docs/METRICS.md` without hardcoded guesses.
 *
 * Usage:
 *   npm run gen:metrics
 *   npx tsx scripts/gen-metrics.ts --vitest-json /path/to/vitest.json
 */
import fs from 'fs';
import path from 'path';

const BACKEND_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BACKEND_ROOT, '..');
const FRONTEND_APP_DIR = path.join(REPO_ROOT, 'frontend', 'app');
const METRICS_OUT_PATH = path.join(REPO_ROOT, 'docs', 'METRICS.md');

function parseCsvRows(filePath: string): Array<Record<string, string>> {
  const lines = fs.readFileSync(filePath, 'utf-8').trim().split(/\r?\n/);
  const headers = lines[0].split(',').map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const values = (line.match(/(".*?"|[^,]*)/g) ?? [])
      .filter((_, idx) => idx % 2 === 0 || line.includes('"') || true);
    // Clean RFC-style quoted CSV split
    const cols: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        cols.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cols.push(current.trim());
    void values;
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = (cols[i] ?? '').replace(/^"|"$/g, '').trim();
    });
    return obj;
  });
}

function countFrontendRoutes(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      count += countFrontendRoutes(full);
    } else if (entry.name === 'page.tsx' || entry.name === 'page.ts') {
      count += 1;
    }
  }
  return count;
}

function getVitestStats(): { testFiles: number; totalTests: number; passedTests: number; failedTests: number } {
  // Read from the committed evidence JSON — never re-run/stale numbers.
  const candidates = [
    process.env.VITEST_JSON_PATH,
    process.argv.find((a) => a.startsWith('--vitest-json='))?.split('=')[1],
    path.join(REPO_ROOT, 'docs', 'evidence', 'vitest-v1.1.json'),
    path.join(BACKEND_ROOT, '..', 'docs', 'evidence', 'vitest-v1.1.json'),
  ].filter(Boolean) as string[];

  let jsonPath = '';
  for (const c of candidates) {
    if (fs.existsSync(c)) { jsonPath = c; break; }
  }

  if (!jsonPath) {
    console.error(
      '[GEN-METRICS] FAIL: vitest evidence JSON not found. Run:\n' +
      '  cd backend && node scripts/capture-vitest-json.mjs ../docs/evidence/vitest-v1.1.json\n' +
      'or set VITEST_JSON_PATH. Refusing to publish stale test counts.'
    );
    process.exit(1);
  }

  try {
    const report = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as {
      numTotalTestSuites?: number;
      numPassedTestSuites?: number;
      numTotalTests?: number;
      numPassedTests?: number;
      numFailedTests?: number;
      testResults?: Array<unknown>;
    };
    if (!report.numTotalTests || report.numTotalTests <= 0) {
      console.error(`[GEN-METRICS] FAIL: ${jsonPath} contains no test counts (numTotalTests=${report.numTotalTests})`);
      process.exit(1);
    }
    return {
      testFiles: report.testResults?.length ?? report.numTotalTestSuites ?? 0,
      totalTests: report.numTotalTests ?? 0,
      passedTests: report.numPassedTests ?? 0,
      failedTests: report.numFailedTests ?? 0,
    };
  } catch (err) {
    console.error(`[GEN-METRICS] FAIL: could not parse ${jsonPath}:`, err);
    process.exit(1);
  }
}

function main() {
  const scenarios = parseCsvRows(path.join(BACKEND_ROOT, 'data', 'scenarios.csv'));
  const incidents = parseCsvRows(path.join(BACKEND_ROOT, 'data', 'incident_scenarios.csv'));
  const iaaRows = parseCsvRows(path.join(BACKEND_ROOT, 'data', 'iaa_sample.csv'));
  const iaaFilled = iaaRows.filter((r) => (r.annotator2_label ?? '').trim() !== '').length;

  const splitIds = JSON.parse(
    fs.readFileSync(path.join(BACKEND_ROOT, 'results', 'test_split_ids.json'), 'utf-8')
  ) as {
    trainCount: number;
    valCount: number;
    testCount: number;
    trainIds: string[];
    valIds: string[];
    testIds: string[];
  };
  const fitSet = new Set([...splitIds.trainIds, ...splitIds.valIds]);
  const overlapCount = splitIds.testIds.filter((id) => fitSet.has(id)).length;

  const weights = JSON.parse(fs.readFileSync(path.join(BACKEND_ROOT, 'weights.json'), 'utf-8')) as {
    w1: number;
    w2: number;
    w3: number;
    w4: number;
    threshold: number;
  };
  const weightSum = (weights.w1 + weights.w2 + weights.w3 + weights.w4).toFixed(4);

  const evalReport = fs.readFileSync(path.join(BACKEND_ROOT, 'results', 'eval_report.md'), 'utf-8');
  const parseEval1Row = (label: string) => {
    const m = evalReport.match(new RegExp(`${label}[^|]*\\| ([\\d.]+) \\| ([\\d.]+) \\| ([\\d.]+)`));
    return m ? { precision: m[1], recall: m[2], f1: m[3] } : { precision: 'N/A', recall: 'N/A', f1: 'N/A' };
  };
  const eval1Fitted = parseEval1Row('Fitted CCEP');
  const eval1Fixed = parseEval1Row('Fixed Threshold');
  const eval1Always = parseEval1Row('Always Escalate');
  const eval4Ir = evalReport.match(/Fitted CCEP \(TT weights → IR\) \| ([\d.]+) \| ([\d.]+) \| ([\d.]+)/);

  const eval2 = JSON.parse(
    fs.readFileSync(path.join(BACKEND_ROOT, 'results', 'eval2_summary.json'), 'utf-8')
  ) as {
    sampleSize: number;
    naiveModel: string;
    runDate: string;
    balancedTheta: number;
    safetyFirstTheta: number;
    conditionA: { balanced: any; safetyFirst: any };
    conditionB: { naive: any };
    conditionC: { balanced: any; safetyFirst: any };
  };

  const eval3 = JSON.parse(
    fs.readFileSync(path.join(BACKEND_ROOT, 'results', 'eval3_kb_impact.json'), 'utf-8')
  ) as {
    kind: string;
    threshold: number;
    totalScenarios: number;
    before: { resolvedCount: number; ratePercent: number };
    after: { resolvedCount: number; ratePercent: number };
    liftPercentagePoints: number;
  };

  const realEvalPath = path.join(BACKEND_ROOT, 'results', 'real_eval_results.json');
  const realEval = fs.existsSync(realEvalPath)
    ? (JSON.parse(fs.readFileSync(realEvalPath, 'utf-8')) as {
        dataset: string;
        label_source: string;
        label_circularity_warning: string;
        total_tickets: number;
        positive_tickets: number;
        negative_tickets: number;
        domain_fitted_mean_weights: { w1: number; w2: number; w3: number; w4: number };
        cv_5fold: Record<string, any>;
        floor_baselines: { always_escalate: any };
        tautological_baselines: { priority_only: any };
        ablation_5fold: Record<string, any>;
        llm_subsample?: {
          model: string;
          sample_size: number;
          always_escalate: any;
          naive_gemini_single_prompt: any;
          ccep_gemini_zeroshot_weights_tuned_theta: any;
          ccep_gemini_domain_fitted_weights: any;
        } | null;
      })
    : null;

  const vitestStats = getVitestStats();
  const frontendRoutes = countFrontendRoutes(FRONTEND_APP_DIR);

  const escCount = scenarios.filter((r) => r.escalate_label === '1').length;
  const autoCount = scenarios.length - escCount;
  const categoriesCount = new Set(scenarios.map((r) => r.category).filter(Boolean)).size;

  const irEscCount = incidents.filter((r) => r.escalate_label === '1').length;
  const irAutoCount = incidents.length - irEscCount;

  const deltaAvsB = (
    parseFloat(eval2.conditionA.balanced.accuracy) - parseFloat(eval2.conditionB.naive.accuracy)
  ).toFixed(1);

  const output = `# NexAgent — Canonical System & Evaluation Metrics

> Generated automatically by \`backend/scripts/gen-metrics.ts\` (\`cd backend && npm run gen:metrics\`).  
> Do not hand-edit numbers here — regenerate after any dataset, test suite, or evaluation change.

---

## 1. Codebase & Test Verification

| Metric | Measured Value | Source |
| :----- | :------------- | :----- |
| Backend Vitest test files | **${vitestStats.testFiles}** | \`npx vitest run --reporter=json\` |
| Backend Vitest passing tests | **${vitestStats.passedTests}/${vitestStats.totalTests}** (${vitestStats.failedTests} failed) | \`npx vitest run --reporter=json\` |
| Backend workflow pipelines | **6** (\`TICKET_TRIAGE\`, \`INCIDENT_RESPONSE\`, \`KB_SELF_LEARNING\`, \`CI_TRIAGE\`, \`BUILD_DEPLOY\`, \`MERGEGATE\`) | \`backend/src/orchestrator/registry.ts\` |
| Frontend App Router pages | **${frontendRoutes}** page routes | \`frontend/app/**/page.tsx\` |

---

## 2. Dataset & Fitted CCEP Parameters

| Item | Value | Caveat / Source |
| :---- | :---- | :-------------- |
| Primary dataset (\`backend/data/scenarios.csv\`) | **N = ${scenarios.length}** scenarios across **${categoriesCount}** categories (${autoCount} AUTO_RESOLVE, ${escCount} ESCALATE) | Synthetic, single annotator |
| Split (\`backend/results/test_split_ids.json\`) | **train=${splitIds.trainCount} / val=${splitIds.valCount} / test=${splitIds.testCount}** (overlap=${overlapCount}) | Stratified 70/15/15, seed=42 |
| Incident cross-domain dataset (\`incident_scenarios.csv\`) | **N = ${incidents.length}** scenarios (${irAutoCount} AUTO_RESOLVE, ${irEscCount} ESCALATE) | Synthetic, single annotator |
| Inter-Annotator Agreement (\`iaa_sample.csv\`) | **${iaaRows.length}** stratified rows sampled; **${iaaFilled}/${iaaRows.length}** second-annotator labels filled | **Second annotator pending** |
| Fitted weights (\`backend/weights.json\`) | \`w1=${weights.w1}\`, \`w2=${weights.w2}\`, \`w3=${weights.w3}\`, \`w4=${weights.w4}\` (sum=\`${weightSum}\`) | LogisticRegression on train=${splitIds.trainCount} |
| Tuned CCEP threshold | **\`θ = ${weights.threshold}\`** | Margin-first sweep on train+val (N=${splitIds.trainCount + splitIds.valCount}) |

---

## 3. Empirical Evaluations (Measured Outputs)

### Eval 1 — 4-Way Baseline Comparison (Held-Out Test Split, N=${splitIds.testCount}, θ=${weights.threshold})

| Baseline | Precision | Recall | F1 | Source |
| :------- | :-------- | :----- | :- | :----- |
| Always Escalate | ${eval1Always.precision} | ${eval1Always.recall} | ${eval1Always.f1} | \`results/eval_report.md\` |
| Fixed Threshold (bootstrap weights, t=0.60) | ${eval1Fixed.precision} | ${eval1Fixed.recall} | ${eval1Fixed.f1} | \`results/eval_report.md\` |
| **Fitted CCEP (θ=${weights.threshold})** | **${eval1Fitted.precision}** | **${eval1Fitted.recall}** | **${eval1Fitted.f1}** | \`results/eval_report.md\` |

> Note: F1=${eval1Fitted.f1} reflects a small, linearly-separable synthetic test split (N=${splitIds.testCount}), not a general production guarantee.

### Eval 2 — Fair Pipeline vs Naive Single-Prompt (Held-Out Test Split, N=${eval2.sampleSize}, \`${eval2.naiveModel}\`, ${eval2.runDate})

Condition A uses \`model_confidence\`, live \`scanGuardrails()\`, train-only per-category error prior (N=${splitIds.trainCount}, zero test leakage), and action-specific reversibility via \`DEFAULT_REVERSIBILITY_MAP\`.

| Approach | Operating Point | Accuracy | Precision | Recall | Missed-Escalation Rate | Escalation Rate |
| :------- | :-------------- | :------- | :-------- | :----- | :--------------------- | :-------------- |
| **A — CCEP Estimated (FAIR)** | Balanced (\`θ=${eval2.balancedTheta}\`) | **${eval2.conditionA.balanced.accuracy}%** | ${eval2.conditionA.balanced.precision}% | ${eval2.conditionA.balanced.recall}% | ${eval2.conditionA.balanced.missedRate}% | ${eval2.conditionA.balanced.escalationRate}% |
| **A — CCEP Estimated (FAIR)** | Safety-First (\`θ=${eval2.safetyFirstTheta}\`) | ${eval2.conditionA.safetyFirst.accuracy}% | ${eval2.conditionA.safetyFirst.precision}% | **${eval2.conditionA.safetyFirst.recall}%** | **${eval2.conditionA.safetyFirst.missedRate}%** | ${eval2.conditionA.safetyFirst.escalationRate}% |
| **B — Naive Single-Prompt** | Confidence \`< 0.70\` | ${eval2.conditionB.naive.accuracy}% | ${eval2.conditionB.naive.precision}% | ${eval2.conditionB.naive.recall}% | ${eval2.conditionB.naive.missedRate}% | ${eval2.conditionB.naive.escalationRate}% |
| **C — CCEP Oracle (Upper Bound)** | Balanced (\`θ=${eval2.balancedTheta}\`) | ${eval2.conditionC.balanced.accuracy}% | ${eval2.conditionC.balanced.precision}% | ${eval2.conditionC.balanced.recall}% | ${eval2.conditionC.balanced.missedRate}% | ${eval2.conditionC.balanced.escalationRate}% |
| **C — CCEP Oracle (Upper Bound)** | Safety-First (\`θ=${eval2.safetyFirstTheta}\`) | ${eval2.conditionC.safetyFirst.accuracy}% | ${eval2.conditionC.safetyFirst.precision}% | ${eval2.conditionC.safetyFirst.recall}% | ${eval2.conditionC.safetyFirst.missedRate}% | ${eval2.conditionC.safetyFirst.escalationRate}% |

Fair accuracy delta at balanced \`θ=${eval2.balancedTheta}\` (A vs B): **+${deltaAvsB} percentage points** (${eval2.conditionA.balanced.accuracy}% vs ${eval2.conditionB.naive.accuracy}%).

### Eval 3 — KB Self-Learning Impact (\`${eval3.kind}\`, fixed \`threshold = ${eval3.threshold}\`)

| Phase | Threshold | Auto-Resolved | Rate |
| :---- | :-------- | :------------ | :--- |
| Before KB ingestion | ${eval3.threshold} | ${eval3.before.resolvedCount}/${eval3.totalScenarios} | ${eval3.before.ratePercent.toFixed(1)}% |
| After KB ingestion (\`${eval3.kind}\`) | ${eval3.threshold} | ${eval3.after.resolvedCount}/${eval3.totalScenarios} | ${eval3.after.ratePercent.toFixed(1)}% |

Lift: **+${eval3.liftPercentagePoints.toFixed(1)}pp** at constant threshold \`${eval3.threshold}\` (parameterised illustrative simulation, not longitudinal telemetry).

### Eval 4 — Zero-Shot Cross-Domain Transfer (Ticket Triage Weights → N=${incidents.length} Incident Scenarios)

| Metric | Value | Source |
| :----- | :---- | :----- |
| Precision | **${eval4Ir ? eval4Ir[1] : 'N/A'}** | \`results/eval_report.md\` |
| Recall | **${eval4Ir ? eval4Ir[2] : 'N/A'}** | \`results/eval_report.md\` |
| F1 | **${eval4Ir ? eval4Ir[3] : 'N/A'}** | \`results/eval_report.md\` |
${
  realEval
    ? `
---

## 5. External Real-World Evaluation (\`${realEval.dataset}\`, N=${realEval.total_tickets})

> **Proxy Label Caveat:** ${realEval.label_source}. ${realEval.label_circularity_warning}

### 5-Fold Cross-Validation (\`${realEval.positive_tickets}\` escalate / \`${realEval.negative_tickets}\` auto-resolve)

| Model / Baseline | Accuracy | Precision | Recall | F1 | FN Rate |
| :--------------- | -------: | --------: | -----: | -: | ------: |
| Zero-Shot CCEP (\`weights.json\`, \`θ=${weights.threshold}\`) | ${(realEval.cv_5fold.ccep_zeroshot_fixed_theta.accuracy * 100).toFixed(2)}% | ${realEval.cv_5fold.ccep_zeroshot_fixed_theta.precision.toFixed(4)} | ${realEval.cv_5fold.ccep_zeroshot_fixed_theta.recall.toFixed(4)} | **${realEval.cv_5fold.ccep_zeroshot_fixed_theta.f1.toFixed(4)}** | ${(realEval.cv_5fold.ccep_zeroshot_fixed_theta.fn_rate * 100).toFixed(2)}% |
| Zero-Shot CCEP (fold-tuned \`θ=${realEval.cv_5fold.ccep_zeroshot_tuned_theta.mean_theta}\`) | ${(realEval.cv_5fold.ccep_zeroshot_tuned_theta.accuracy * 100).toFixed(2)}% | ${realEval.cv_5fold.ccep_zeroshot_tuned_theta.precision.toFixed(4)} | ${realEval.cv_5fold.ccep_zeroshot_tuned_theta.recall.toFixed(4)} | ${realEval.cv_5fold.ccep_zeroshot_tuned_theta.f1.toFixed(4)} | ${(realEval.cv_5fold.ccep_zeroshot_tuned_theta.fn_rate * 100).toFixed(2)}% |
| Domain-Fitted CCEP (in-fold LR, \`θ=${realEval.cv_5fold.ccep_domain_fitted.mean_theta}\`) | ${(realEval.cv_5fold.ccep_domain_fitted.accuracy * 100).toFixed(2)}% | ${realEval.cv_5fold.ccep_domain_fitted.precision.toFixed(4)} | ${realEval.cv_5fold.ccep_domain_fitted.recall.toFixed(4)} | **${realEval.cv_5fold.ccep_domain_fitted.f1.toFixed(4)}** | ${(realEval.cv_5fold.ccep_domain_fitted.fn_rate * 100).toFixed(2)}% |
| Confidence-Only Baseline (\`1 - TF-IDF conf\`) | ${(realEval.cv_5fold.baseline_confidence_only.accuracy * 100).toFixed(2)}% | ${realEval.cv_5fold.baseline_confidence_only.precision.toFixed(4)} | ${realEval.cv_5fold.baseline_confidence_only.recall.toFixed(4)} | ${realEval.cv_5fold.baseline_confidence_only.f1.toFixed(4)} | ${(realEval.cv_5fold.baseline_confidence_only.fn_rate * 100).toFixed(2)}% |
| Always-Escalate Floor | ${(realEval.floor_baselines.always_escalate.accuracy * 100).toFixed(2)}% | ${realEval.floor_baselines.always_escalate.precision.toFixed(4)} | ${realEval.floor_baselines.always_escalate.recall.toFixed(4)} | ${realEval.floor_baselines.always_escalate.f1.toFixed(4)} | 0.00% |
| ~~Priority-Only~~ *(tautological)* | ~~100.00%~~ | ~~1.0000~~ | ~~1.0000~~ | ~~1.0000~~ | ~~0.00%~~ |

- Learned domain mean weights: \`w1=${realEval.domain_fitted_mean_weights.w1}, w2=${realEval.domain_fitted_mean_weights.w2}, w3=${realEval.domain_fitted_mean_weights.w3}, w4=${realEval.domain_fitted_mean_weights.w4}\`
- 5-Fold Signal Ablation (Domain-Fitted CCEP): \`full=${realEval.ablation_5fold.full_4_signals.f1.toFixed(4)}\`, \`no_confidence=${realEval.ablation_5fold.no_confidence.f1.toFixed(4)}\` (\`-${(realEval.ablation_5fold.full_4_signals.f1 - realEval.ablation_5fold.no_confidence.f1).toFixed(4)}\`), \`no_category_err=${realEval.ablation_5fold.no_category_err.f1.toFixed(4)}\`, \`no_guardrail=${realEval.ablation_5fold.no_guardrail.f1.toFixed(4)}\`, \`no_reversibility=${realEval.ablation_5fold.no_reversibility.f1.toFixed(4)}\`
${
  realEval.llm_subsample
    ? `
### Live LLM Stratified Subsample (\`N=${realEval.llm_subsample.sample_size}\` via \`${realEval.llm_subsample.model}\`)

| Model on ${realEval.llm_subsample.sample_size} Real IT Tickets | Accuracy | Precision | Recall | F1 |
| :--------------------------------- | -------: | --------: | -----: | -: |
| Always-Escalate Floor | ${(realEval.llm_subsample.always_escalate.accuracy * 100).toFixed(2)}% | ${realEval.llm_subsample.always_escalate.precision.toFixed(4)} | ${realEval.llm_subsample.always_escalate.recall.toFixed(4)} | ${realEval.llm_subsample.always_escalate.f1.toFixed(4)} |
| Naive Single-Prompt Gemini (\`escalate\` boolean) | ${(realEval.llm_subsample.naive_gemini_single_prompt.accuracy * 100).toFixed(2)}% | ${realEval.llm_subsample.naive_gemini_single_prompt.precision.toFixed(4)} | ${realEval.llm_subsample.naive_gemini_single_prompt.recall.toFixed(4)} | ${realEval.llm_subsample.naive_gemini_single_prompt.f1.toFixed(4)} |
| **CCEP + Real Gemini (\`weights.json\`, \`θ=${realEval.llm_subsample.ccep_gemini_zeroshot_weights_tuned_theta.theta}\`)** | **${(realEval.llm_subsample.ccep_gemini_zeroshot_weights_tuned_theta.accuracy * 100).toFixed(2)}%** | **${realEval.llm_subsample.ccep_gemini_zeroshot_weights_tuned_theta.precision.toFixed(4)}** | **${realEval.llm_subsample.ccep_gemini_zeroshot_weights_tuned_theta.recall.toFixed(4)}** | **${realEval.llm_subsample.ccep_gemini_zeroshot_weights_tuned_theta.f1.toFixed(4)}** |
| CCEP + Real Gemini (TF-IDF-fitted \`w\`, \`θ=${realEval.llm_subsample.ccep_gemini_domain_fitted_weights.theta}\`) | ${(realEval.llm_subsample.ccep_gemini_domain_fitted_weights.accuracy * 100).toFixed(2)}% | ${realEval.llm_subsample.ccep_gemini_domain_fitted_weights.precision.toFixed(4)} | ${realEval.llm_subsample.ccep_gemini_domain_fitted_weights.recall.toFixed(4)} | ${realEval.llm_subsample.ccep_gemini_domain_fitted_weights.f1.toFixed(4)} |
`
    : ''
}`
    : ''
}
`;

  fs.mkdirSync(path.dirname(METRICS_OUT_PATH), { recursive: true });
  fs.writeFileSync(METRICS_OUT_PATH, output, 'utf-8');
  console.log(`[GEN-METRICS] Wrote ${METRICS_OUT_PATH} (${vitestStats.passedTests}/${vitestStats.totalTests} tests across ${vitestStats.testFiles} files, ${frontendRoutes} frontend routes).`);
}

main();
