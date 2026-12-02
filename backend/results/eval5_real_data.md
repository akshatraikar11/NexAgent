# Evaluation 5 — Real-World IT Ticket Benchmark (`shreyabatra6/it-ticket-triage`)

> **⚠ Proxy Label Limitation (Read First)**
>
> Public IT support datasets do not publish ground-truth human automation outcomes ("safe to auto-resolve" vs. "must escalate"). `scripts/fetch_hf_dataset.py` derives `escalate_label` directly from ticket priority (`Critical`/`High` -> `1`, `Medium`/`Low` -> `0`), and derives `action_reversibility_weight` statically by ticket category.
>
> Accordingly, `baseline_priority_only` achieves **F1 = 1.0000** by construction because it reproduces the label rule. It is excluded from model comparison as a tautological sanity check. This evaluation measures external text generalization, cross-domain threshold transfer, signal ablation, and live Gemini calibration—not production human-outcome accuracy. The proper test in production is a shadow-mode pilot with verified operator outcomes.

---

## 1. Setup & Formula Alignment

- **Dataset:** 2,000 real IT support tickets from HuggingFace (`shreyabatra6/it-ticket-triage`) across 8 categories (`Software` 376, `Access/Accounts` 355, `Hardware` 272, `Network` 240, `Email` 225, `Printer` 199, `Other` 168, `Security` 165).
- **Class Balance:** 793 escalate (`39.65%`) / 1,207 auto-resolve (`60.35%`).
- **CCEP Formula (`backend/src/ccep/scorer.ts` parity):**
  `score = w1 * (1 - confidence) + w2 * category_err + w3 * guardrail + w4 * reversibility`
- **Leak-Free Cross-Validation:** 5-fold stratified CV (`seed=42`). Within every fold, L2-normalized TF-IDF (`max_features=3000`, 1–2 ngrams) centroids, Laplace-smoothed category escalation priors, Logistic Regression non-negative L1-normalized weights, and balanced thresholds (`recall >= 0.75`) are fit strictly on the 1,600 training tickets and evaluated on the held-out 400 test tickets.

---

## 2. Full 2,000-Ticket 5-Fold Cross-Validation Results

| Model / Baseline | Accuracy | Precision | Recall | F1 | FN Rate | Notes |
|---|---:|---:|---:|---:|---:|---|
| **CCEP Zero-Shot (`weights.json`, `θ=0.32`)** | 0.6365 (±0.0221) | 0.5255 | **0.8663** | **0.6540** (±0.0179) | 13.37% | Unmodified synthetic weights (`0.2562/0.2260/0.1677/0.3502`) |
| **CCEP Zero-Shot (`weights.json`, fold `θ=0.324`)** | 0.6490 (±0.0346) | 0.5374 | 0.8524 | 0.6586 (±0.0258) | 14.76% | Frozen synthetic weights, per-fold threshold calibration |
| **CCEP Domain-Fitted (LR, fold `θ=0.45`)** | 0.8190 (±0.0255) | 0.7634 | 0.7906 | **0.7762** (±0.0285) | 20.94% | Mean learned weights `0.8464 / 0.0670 / 0.0772 / 0.0094` |
| **Confidence-Only (`1 - TF-IDF conf`)** | **0.8370** (±0.0258) | **0.7898** | 0.8032 | **0.7962** (±0.0322) | 19.68% | Text signal alone (no static per-category reversibility noise) |
| **Always Escalate (floor)** | 0.3965 | 0.3965 | 1.0000 | 0.5678 | 0.00% | Trivial floor: 1,207 unnecessary escalations |
| ~~Priority-Only~~ *(tautological)* | ~~1.0000~~ | ~~1.0000~~ | ~~1.0000~~ | ~~1.0000~~ | ~~0.00%~~ | Reproduces label definition (`Priority in {Critical, High}`) |

- **300-Resample Out-of-Fold Bootstrap 95% CI (Domain-Fitted CCEP):** F1 `0.7757` (`[0.7534, 0.7983]`), Recall `0.7908` (`[0.7594, 0.8158]`), Accuracy `0.8186` (`[0.8025, 0.8360]`).

---

## 3. Signal Ablation (5-Fold Domain-Fitted CCEP)

| Variant | F1 (Mean ± Std) | Delta vs Full | Accuracy | Recall |
|---|---:|---:|---:|---:|
| **Full 4-Signal CCEP** | **0.7762** (±0.0285) | — | 0.8190 | 0.7906 |
| Minus Confidence (`-w1`) | 0.6017 (±0.0099) | **-0.1745** | 0.5635 | 0.8322 |
| Minus Category Error Rate (`-w2`) | 0.7821 (±0.0273) | +0.0059 | 0.8285 | 0.7767 |
| Minus Guardrail (`-w3`) | 0.7754 (±0.0258) | -0.0008 | 0.8215 | 0.7792 |
| Minus Reversibility (`-w4`) | 0.7765 (±0.0267) | +0.0003 | 0.8170 | 0.8007 |

**Why `-w2` and `-w4` stay flat / slightly higher on this dataset:**
In `shreyabatra6/it-ticket-triage`, ground truth is derived purely from ticket text/priority, while `action_reversibility_weight` is an uncalibrated per-category constant assigned during CSV import (rather than real per-ticket tool risk). Adding an uninformative constant slightly dilutes pure text discrimination (`0.7962` Confidence-Only vs `0.7762` 4-signal), whereas removing text uncertainty (`-w1`) collapses F1 by `17.45` points (`0.7762 -> 0.6017`).

---

## 4. Real Live LLM Subsample (60 Stratified Tickets via `gemini-flash-lite-latest`)

To evaluate genuine LLM uncertainty calibration beyond TF-IDF, `eval_real_dataset.py --llm-sample=60` queried Gemini Flash-Lite on 60 stratified tickets (`24 escalate / 36 auto-resolve`, `40.0%` positive rate) with any leading `<Priority> priority:` header stripped so predictions reflect raw symptom text (`results/eval5_llm_cache.json`, replayable offline via `--use-llm-cache`):

| Model on 60 Real IT Tickets | Accuracy | Precision | Recall | F1 | FN Rate (Missed) |
|---|---:|---:|---:|---:|---:|
| **Always Escalate (floor)** | 0.4000 | 0.4000 | 1.0000 | 0.5714 | 0/24 (0.00%) |
| **Naive Single-Prompt Gemini (`escalate` bool)** | 0.5000 | 0.4318 | 0.7917 | **0.5588** | 5/24 (20.83%) |
| **CCEP + Real Gemini (`weights.json`, `θ=0.30`)** | **0.5500** | **0.4681** | **0.9167** | **0.6197** | **2/24 (8.33%)** |
| **CCEP + Real Gemini (`w1=0.8464`, `θ=0.45`)** | 0.5000 | 0.4318 | 0.7917 | 0.5588 | 5/24 (20.83%) |

**Key takeaway:** On raw real IT ticket text where naive single-prompt Gemini achieves `F1 = 0.5588` (`79.17%` recall, missing `5/24` high-priority tickets), wrapping Gemini's `auto_resolve_confidence` inside CCEP with balanced multi-signal weights (`weights.json`) raises **F1 by +0.0609 (`0.5588 -> 0.6197`)** and lifts escalation **Recall from 79.17% to 91.67%** (`2/24` misses), while outperforming TF-IDF-overfitted weights (`w1=0.8464`) when transferred to live LLM outputs.
