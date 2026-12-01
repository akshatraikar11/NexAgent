# NexAgent â€” Canonical System & Evaluation Metrics

> Generated automatically by `backend/scripts/gen-metrics.ts` (`cd backend && npm run gen:metrics`).  
> Do not hand-edit numbers here â€” regenerate after any dataset, test suite, or evaluation change.

---

## 1. Codebase & Test Verification

| Metric | Measured Value | Source |
| :----- | :------------- | :----- |
| Backend Vitest test files | **44** | `npx vitest run --reporter=json` |
| Backend Vitest passing tests | **260/260** (0 failed) | `npx vitest run --reporter=json` |
| Backend workflow pipelines | **6** (`TICKET_TRIAGE`, `INCIDENT_RESPONSE`, `KB_SELF_LEARNING`, `CI_TRIAGE`, `BUILD_DEPLOY`, `MERGEGATE`) | `backend/src/orchestrator/registry.ts` |
| Frontend App Router pages | **20** page routes | `frontend/app/**/page.tsx` |

---

## 2. Dataset & Fitted CCEP Parameters

| Item | Value | Caveat / Source |
| :---- | :---- | :-------------- |
| Primary dataset (`backend/data/scenarios.csv`) | **N = 300** scenarios across **9** categories (143 AUTO_RESOLVE, 157 ESCALATE) | Synthetic, single annotator |
| Split (`backend/results/test_split_ids.json`) | **train=210 / val=45 / test=45** (overlap=0) | Stratified 70/15/15, seed=42 |
| Incident cross-domain dataset (`incident_scenarios.csv`) | **N = 30** scenarios (12 AUTO_RESOLVE, 18 ESCALATE) | Synthetic, single annotator |
| Inter-Annotator Agreement (`iaa_sample.csv`) | **40** stratified rows sampled; **0/40** second-annotator labels filled | **Second annotator pending** |
| Fitted weights (`backend/weights.json`) | `w1=0.2562`, `w2=0.226`, `w3=0.1677`, `w4=0.3502` (sum=`1.0001`) | LogisticRegression on train=210 |
| Tuned CCEP threshold | **`Î¸ = 0.32`** | Margin-first sweep on train+val (N=255) |

---

## 3. Empirical Evaluations (Measured Outputs)

### Eval 1 â€” 4-Way Baseline Comparison (Held-Out Test Split, N=45, Î¸=0.32)

| Baseline | Precision | Recall | F1 | Source |
| :------- | :-------- | :----- | :- | :----- |
| Always Escalate | 0.511 | 1.000 | 0.676 | `results/eval_report.md` |
| Fixed Threshold (bootstrap weights, t=0.60) | 1.000 | 0.261 | 0.414 | `results/eval_report.md` |
| **Fitted CCEP (Î¸=0.32)** | **1.000** | **1.000** | **1.000** | `results/eval_report.md` |

> Note: F1=1.000 reflects a small, linearly-separable synthetic test split (N=45), not a general production guarantee.

### Eval 2 â€” Fair Pipeline vs Naive Single-Prompt (Held-Out Test Split, N=45, `gemini-flash-lite-latest`, 2026-11-29)

Condition A uses `model_confidence`, live `scanGuardrails()`, train-only per-category error prior (N=210, zero test leakage), and action-specific reversibility via `DEFAULT_REVERSIBILITY_MAP`.

| Approach | Operating Point | Accuracy | Precision | Recall | Missed-Escalation Rate | Escalation Rate |
| :------- | :-------------- | :------- | :-------- | :----- | :--------------------- | :-------------- |
| **A â€” CCEP Estimated (FAIR)** | Balanced (`Î¸=0.32`) | **86.7%** | 90.5% | 82.6% | 17.4% | 46.7% |
| **A â€” CCEP Estimated (FAIR)** | Safety-First (`Î¸=0.25`) | 91.1% | 85.2% | **100.0%** | **0.0%** | 60.0% |
| **B â€” Naive Single-Prompt** | Confidence `< 0.70` | 48.9% | 0.0% | 0.0% | 100.0% | 0.0% |
| **C â€” CCEP Oracle (Upper Bound)** | Balanced (`Î¸=0.32`) | 100.0% | 100.0% | 100.0% | 0.0% | 51.1% |
| **C â€” CCEP Oracle (Upper Bound)** | Safety-First (`Î¸=0.25`) | 97.8% | 95.8% | 100.0% | 0.0% | 53.3% |

Fair accuracy delta at balanced `Î¸=0.32` (A vs B): **+37.8 percentage points** (86.7% vs 48.9%).

### Eval 3 â€” KB Self-Learning Impact (`illustrative simulation`, fixed `threshold = 0.82`)

| Phase | Threshold | Auto-Resolved | Rate |
| :---- | :-------- | :------------ | :--- |
| Before KB ingestion | 0.82 | 11/20 | 55.0% |
| After KB ingestion (`illustrative simulation`) | 0.82 | 14/20 | 70.0% |

Lift: **+15.0pp** at constant threshold `0.82` (parameterised illustrative simulation, not longitudinal telemetry).

### Eval 4 â€” Zero-Shot Cross-Domain Transfer (Ticket Triage Weights â†’ N=30 Incident Scenarios)

| Metric | Value | Source |
| :----- | :---- | :----- |
| Precision | **0.947** | `results/eval_report.md` |
| Recall | **1.000** | `results/eval_report.md` |
| F1 | **0.973** | `results/eval_report.md` |

---

## 5. Real-World Evaluation — External IT Ticket Dataset

> Source: [shreyabatra6/it-ticket-triage](https://huggingface.co/datasets/shreyabatra6/it-ticket-triage) · HuggingFace · CC-BY-4.0 · 2,000 real email-format IT support tickets  
> Evidence: `docs/evidence/real_eval_results.json`  
> **Important:** `escalate_label` is derived from Priority (Critical/High=1, Medium/Low=0) — this makes the priority-only baseline trivially perfect (tautological). The meaningful comparisons are CCEP vs confidence-only and CCEP vs always-escalate.

### 5-fold Stratified Cross-Validation (n=2,000, TF-IDF confidence proxy, no LLM API calls)

| Metric | Mean ± SD |
| :---- | :-------- |
| Accuracy | **0.577 ± 0.026** |
| Precision | **0.483 ± 0.018** |
| Recall | **0.853 ± 0.056** |
| **F1** | **0.615 ± 0.015** |
| Optimal theta (per fold) | 0.206 ± 0.005 |

### Operating Points (held-out 400 rows, train=1600)

| Approach | theta | Accuracy | Precision | Recall | Missed-Esc | F1 | F1 95% CI |
| :------- | :---- | :------- | :-------- | :----- | :--------- | :- | :-------- |
| **CCEP balanced** | 0.21 | 58.8% | 47.4% | **85.4%** | 14.6% | **0.610** | [0.552, 0.660] |
| **CCEP safety-first** | 0.22 | 60.3% | 48.3% | 76.8% | 23.2% | 0.593 | — |
| Confidence-only baseline | 0.10 | 62.0% | 33.3% | 0.7% | 99.3% | 0.013 | [0.000, 0.044] |
| Always-escalate | — | 37.8% | 37.8% | 100% | 0% | 0.548 | — |

### Ablation — F1 delta from dropping each signal

| Signal dropped | F1 | ? vs full CCEP |
| :------------- | :- | :------------- |
| w2 historical_error_rate (dropped) | 0.571 | **-0.039** (largest) |
| w3 guardrail_score (dropped) | 0.584 | -0.026 |
| w4 reversibility (dropped) | 0.596 | -0.014 |
| w1 model_confidence (dropped) | 0.604 | -0.006 (smallest, TF-IDF proxy) |

> All four signals contribute. w2 (error rate) is the largest individual contributor with this proxy; w1 (confidence) will rank higher with real LLM calls where it correlates directly with ticket complexity.

### Limitations

- Confidence signal (w1) is a bag-of-words TF-IDF proxy — not real Gemini+Groq dual-model output. With real LLM calls the CCEP recall and F1 are expected to improve (see eval2_summary.json for LLM-backed Condition A: 86.7% accuracy).
- Priority-only baseline scores F1=1.000 because `escalate_label` was derived from Priority — this baseline answers a different question (can you reproduce the mapping?) not "can you decide escalation independently?".
- Single annotator; second annotator pending (see `data/annotator2_template.csv`).
