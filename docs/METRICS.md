# NexAgent — Canonical System & Evaluation Metrics

> Generated automatically by `backend/scripts/gen-metrics.ts` (`cd backend && npm run gen:metrics`).  
> Do not hand-edit numbers here — regenerate after any dataset, test suite, or evaluation change.

---

## 1. Codebase & Test Verification

| Metric | Measured Value | Source |
| :----- | :------------- | :----- |
| Backend Vitest test files | **44** | `npx vitest run --reporter=json` |
| Backend Vitest passing tests | **259/259** (0 failed) | `npx vitest run --reporter=json` |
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
| Tuned CCEP threshold | **`θ = 0.32`** | Margin-first sweep on train+val (N=255) |

---

## 3. Empirical Evaluations (Measured Outputs)

### Eval 1 — 4-Way Baseline Comparison (Held-Out Test Split, N=45, θ=0.32)

| Baseline | Precision | Recall | F1 | Source |
| :------- | :-------- | :----- | :- | :----- |
| Always Escalate | 0.511 | 1.000 | 0.676 | `results/eval_report.md` |
| Fixed Threshold (bootstrap weights, t=0.60) | 1.000 | 0.261 | 0.414 | `results/eval_report.md` |
| **Fitted CCEP (θ=0.32)** | **1.000** | **1.000** | **1.000** | `results/eval_report.md` |

> Note: F1=1.000 reflects a small, linearly-separable synthetic test split (N=45), not a general production guarantee.

### Eval 2 — Fair Pipeline vs Naive Single-Prompt (Held-Out Test Split, N=45, `gemini-flash-lite-latest`, 2026-11-29)

Condition A uses `model_confidence`, live `scanGuardrails()`, train-only per-category error prior (N=210, zero test leakage), and action-specific reversibility via `DEFAULT_REVERSIBILITY_MAP`.

| Approach | Operating Point | Accuracy | Precision | Recall | Missed-Escalation Rate | Escalation Rate |
| :------- | :-------------- | :------- | :-------- | :----- | :--------------------- | :-------------- |
| **A — CCEP Estimated (FAIR)** | Balanced (`θ=0.32`) | **86.7%** | 90.5% | 82.6% | 17.4% | 46.7% |
| **A — CCEP Estimated (FAIR)** | Safety-First (`θ=0.25`) | 91.1% | 85.2% | **100.0%** | **0.0%** | 60.0% |
| **B — Naive Single-Prompt** | Confidence `< 0.70` | 48.9% | 0.0% | 0.0% | 100.0% | 0.0% |
| **C — CCEP Oracle (Upper Bound)** | Balanced (`θ=0.32`) | 100.0% | 100.0% | 100.0% | 0.0% | 51.1% |
| **C — CCEP Oracle (Upper Bound)** | Safety-First (`θ=0.25`) | 97.8% | 95.8% | 100.0% | 0.0% | 53.3% |

Fair accuracy delta at balanced `θ=0.32` (A vs B): **+37.8 percentage points** (86.7% vs 48.9%).

### Eval 3 — KB Self-Learning Impact (`illustrative simulation`, fixed `threshold = 0.82`)

| Phase | Threshold | Auto-Resolved | Rate |
| :---- | :-------- | :------------ | :--- |
| Before KB ingestion | 0.82 | 11/20 | 55.0% |
| After KB ingestion (`illustrative simulation`) | 0.82 | 14/20 | 70.0% |

Lift: **+15.0pp** at constant threshold `0.82` (parameterised illustrative simulation, not longitudinal telemetry).

### Eval 4 — Zero-Shot Cross-Domain Transfer (Ticket Triage Weights → N=30 Incident Scenarios)

| Metric | Value | Source |
| :----- | :---- | :----- |
| Precision | **0.947** | `results/eval_report.md` |
| Recall | **1.000** | `results/eval_report.md` |
| F1 | **0.973** | `results/eval_report.md` |
