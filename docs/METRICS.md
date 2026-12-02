# NexAgent — Canonical System & Evaluation Metrics

> Generated automatically by `backend/scripts/gen-metrics.ts` (`cd backend && npm run gen:metrics`).  
> Do not hand-edit numbers here — regenerate after any dataset, test suite, or evaluation change.

---

## 1. Codebase & Test Verification

| Metric | Measured Value | Source |
| :----- | :------------- | :----- |
| Backend Vitest test files | **49** | `npx vitest run --reporter=json` |
| Backend Vitest passing tests | **286/286** (0 failed) | `npx vitest run --reporter=json` |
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

---

## 5. External Real-World Evaluation (`shreyabatra6/it-ticket-triage`, N=2000)

> **Proxy Label Caveat:** proxy — escalate_label derived from Priority (Critical/High=1, Medium/Low=0); no independent human escalation labels exist in this dataset. baseline_priority_only scores F1=1.000 by construction because it reproduces the label rule exactly. This means the test measures CCEP against its own label definition, not against human escalation judgment. The proper test is a shadow pilot on a company's own data with human-annotated outcomes.

### 5-Fold Cross-Validation (`793` escalate / `1207` auto-resolve)

| Model / Baseline | Accuracy | Precision | Recall | F1 | FN Rate |
| :--------------- | -------: | --------: | -----: | -: | ------: |
| Zero-Shot CCEP (`weights.json`, `θ=0.32`) | 63.65% | 0.5255 | 0.8663 | **0.6540** | 13.37% |
| Zero-Shot CCEP (fold-tuned `θ=0.324`) | 64.90% | 0.5374 | 0.8524 | 0.6586 | 14.76% |
| Domain-Fitted CCEP (in-fold LR, `θ=0.45`) | 81.90% | 0.7634 | 0.7906 | **0.7762** | 20.94% |
| Confidence-Only Baseline (`1 - TF-IDF conf`) | 83.70% | 0.7898 | 0.8032 | 0.7962 | 19.68% |
| Always-Escalate Floor | 39.65% | 0.3965 | 1.0000 | 0.5678 | 0.00% |
| ~~Priority-Only~~ *(tautological)* | ~~100.00%~~ | ~~1.0000~~ | ~~1.0000~~ | ~~1.0000~~ | ~~0.00%~~ |

- Learned domain mean weights: `w1=0.8464, w2=0.067, w3=0.0772, w4=0.0094`
- 5-Fold Signal Ablation (Domain-Fitted CCEP): `full=0.7762`, `no_confidence=0.6017` (`-0.1745`), `no_category_err=0.7821`, `no_guardrail=0.7754`, `no_reversibility=0.7765`

### Live LLM Stratified Subsample (`N=60` via `gemini-flash-lite-latest`)

| Model on 60 Real IT Tickets | Accuracy | Precision | Recall | F1 |
| :--------------------------------- | -------: | --------: | -----: | -: |
| Always-Escalate Floor | 40.00% | 0.4000 | 1.0000 | 0.5714 |
| Naive Single-Prompt Gemini (`escalate` boolean) | 50.00% | 0.4318 | 0.7917 | 0.5588 |
| **CCEP + Real Gemini (`weights.json`, `θ=0.3`)** | **55.00%** | **0.4681** | **0.9167** | **0.6197** |
| CCEP + Real Gemini (TF-IDF-fitted `w`, `θ=0.45`) | 50.00% | 0.4318 | 0.7917 | 0.5588 |

