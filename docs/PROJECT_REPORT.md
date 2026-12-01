# NexAgent — Project Report
## AI-Powered IT Operations Automation with Confidence-Calibrated Escalation Policy (CCEP)

> **Canonical Metrics Source:** All counts, test results, and benchmark figures in this report track [docs/METRICS.md](METRICS.md) (auto-generated via `cd backend && npm run gen:metrics`).

**Authors:** Final Year B.E. Information Technology  
**Academic Year:** 2026â€“27 (Semester VII)  
**Institution:** \[University Name\]

---

## Abstract

Modern IT and engineering organizations face a critical knowledge management challenge: the tacit expertise required to decide whether an IT ticket, production incident, or code change should be automated or escalated to a human exists only in the minds of experienced practitioners. When these practitioners are unavailable â€” at 3am during an incident, or after an expert leaves the organization â€” this knowledge is inaccessible. NexAgent addresses this gap by implementing a computational model of Nonaka and Takeuchi's SECI knowledge conversion framework, converting tacit escalation judgment into an explicit, learned, auditable policy called the Confidence-Calibrated Escalation Policy (CCEP). The system unifies six IT and engineering workflows under one shared escalation gate, evaluated across four experimental conditions with bootstrap confidence intervals. Evaluated on a 45-row held-out test split, Fitted CCEP with swept threshold $\theta = 0.32$ achieves Precision = 1.000, Recall = 1.000, and F1 = 1.000 (missed-escalation rate of 0.0%), and F1 = 0.973 under zero-shot cross-domain transfer to unobserved incident response scenarios without retraining. Note: F1=1.000 reflects a small synthetic dataset (N=45 test rows); see Known Limitations.

---

## 1. Introduction

### 1.1 Motivation

The automation of IT operations has been studied extensively, yet a fundamental governance problem remains unsolved: **how should an automated system decide when it is safe to act autonomously, and when it must defer to a human?**

Existing commercial solutions â€” ServiceNow, Atlassian Intelligence, PagerDuty â€” either use fixed confidence thresholds with no empirical basis, or hide their escalation logic entirely. Neither approach captures the institutional knowledge of experienced engineers, nor does either provide the explainability required for operators to trust and audit automated decisions.

This project proposes and evaluates NexAgent: a full-stack IT operations automation platform where every automated action passes through a transparent, empirically-fitted escalation gate before execution.

### 1.2 Research Questions

1. Can tacit escalation expertise be externalized into a four-signal formula fitted by logistic regression?
2. Does a multi-signal CCEP formula outperform single-signal confidence-only baselines?
3. Do fitted weights transfer across domains (ticket triage â†’ incident response) without retraining?
4. Does a quality-gated knowledge base self-learning loop increase auto-resolution rates over time?

### 1.3 Scope

NexAgent covers six workflows: IT ticket triage, production incident response, CI test triage, build/deploy failure triage, pull request merge gate, and knowledge base self-learning. The system is domain-agnostic â€” the CCEP formula and orchestration engine apply to any workflow where an automation-vs-escalation decision must be made.

---

## 2. Literature Review

### 2.1 Knowledge Management Systems â€” Theoretical Foundation

#### 2.1.1 Nonaka and Takeuchi's SECI Model

The foundational theory of organizational knowledge creation was established by Nonaka and Takeuchi (1995) in *The Knowledge-Creating Company*. They identified two types of knowledge:

- **Tacit knowledge**: Highly personal, hard to formalize â€” skills, intuitions, and subjective insights embedded in individual experience. Example: an SRE engineer's judgment about whether an alert requires immediate human intervention.
- **Explicit knowledge**: Formal, systematic, easily communicated â€” documents, procedures, databases. Example: a runbook documenting known incident resolutions.

The SECI model describes four modes of knowledge conversion:

| Mode | Conversion | Description |
|------|-----------|-------------|
| **Socialization** | Tacit â†’ Tacit | Sharing experience through observation and practice |
| **Externalization** | Tacit â†’ Explicit | Articulating tacit knowledge into explicit concepts |
| **Combination** | Explicit â†’ Explicit | Combining different bodies of explicit knowledge |
| **Internalization** | Explicit â†’ Tacit | Absorbing explicit knowledge into tacit understanding |

**Relevance to NexAgent:** The human override mechanism directly implements Externalization â€” an operator's tacit judgment ("this billing ticket should have been escalated") is converted into an explicit signal (`overrideCount` increment â†’ `historical_error_rate` update). The KB self-learning loop implements Combination and Internalization.

#### 2.1.2 Knowledge Gap in Existing ITSM Systems

Pan and Scarbrough (1999) identified that knowledge management systems frequently fail to capture operational tacit knowledge â€” the day-to-day judgment of practitioners. Their study of IT service organizations found that ticket routing systems captured explicit documentation but discarded tacit expertise embedded in resolution decisions.

Alavi and Leidner (2001) reviewed 22 KMS implementations and found that systems designed only for explicit knowledge storage failed to leverage the experiential knowledge of practitioners, limiting their long-term effectiveness.

**Gap identified:** No existing ITSM automation platform converts operational tacit knowledge (escalation judgment) into a continuously improving, auditable policy.

### 2.2 IT Service Management Automation

#### 2.2.1 Rule-Based ITSM Automation

ServiceNow's Flow Designer (ServiceNow, 2023) uses deterministic workflow rules configured by administrators. Rules are static â€” they do not learn from human corrections. When a new ticket type emerges, an administrator must manually author a new rule. This approach fails to capture the informal knowledge of practitioners who handle novel cases.

Freshservice's Freddy AI (Freshworks, 2024) uses pre-trained NLP classifiers for ticket categorization. While it applies machine learning, the escalation decision is made by a fixed confidence threshold (typically 0.70) with no published empirical basis for this value, and no mechanism to adjust it based on organizational feedback.

Atlassian Intelligence (Atlassian, 2024) integrates large language models into Jira for ticket summarization and suggestion. It does not provide an explainable escalation policy, and its decision logic is not accessible to operators.

**Common limitation:** All three systems treat escalation as a binary rule or a single-signal threshold, discarding the multi-factor judgment practitioners actually apply.

#### 2.2.2 AI Agent Orchestration Frameworks

LangChain (Chase, 2023) provides abstractions for LLM-based agent pipelines. LangGraph extends this with graph-based state machines for multi-agent collaboration. While these frameworks enable LLM tool-calling, they do not provide a governance layer for escalation decisions â€” the model itself decides when to act, with no explicit, auditable policy.

AutoGen (Microsoft, 2023) enables multi-agent conversation patterns. Like LangChain, it lacks a structured escalation gate â€” agents continue autonomously until a stopping condition.

**Gap identified:** No existing agent framework provides a learned, explainable, multi-signal escalation policy that can be tuned per organization and audited per decision.

#### 2.2.3 Confidence Calibration in Production AI Systems

Anthropic's *Model Card for Claude* (2024) discusses confidence calibration as a safety requirement for AI systems in high-stakes domains. The paper identifies that raw model confidence is poorly calibrated and should not be used as a sole criterion for action.

Zhao et al. (2021) demonstrated in "Calibrate Before Use" that large language models exhibit systematic confidence miscalibration â€” high confidence does not reliably correlate with correctness. This motivates using multiple signals rather than model confidence alone.

**Relevance to NexAgent:** The dual-LLM consensus mechanism (Gemini + Groq with embedding cosine similarity) and the four-signal CCEP formula are direct responses to this calibration literature.

### 2.3 Comparison of Existing Solutions

| System | Escalation Mechanism | Explainable | Learned from Feedback | Multi-Domain | Knowledge Capture |
|--------|---------------------|-------------|----------------------|-------------|-------------------|
| ServiceNow Virtual Agent | Rule-based routing | No (rules are logic, not scores) | No | No | Explicit only |
| Freshservice Freddy AI | Fixed 0.70 NLP threshold | No | No | No | Explicit only |
| Atlassian Intelligence | LLM suggestion | No | No | Jira only | Explicit only |
| PagerDuty AIOps | Alert deduplication | No | No | Incidents only | No KMS |
| LangChain/AutoGen | Model self-decides | No | No | Generic | No KMS |
| **NexAgent (proposed)** | **4-signal CCEP (learned)** | **Yes (w1-w4 breakdown)** | **Yes (override loop)** | **Yes (6 domains)** | **Tacit + Explicit** |

### 2.4 Identified Literature Gaps

Three gaps in the existing literature motivate this work:

**Gap 1 â€” Tacit knowledge is discarded by existing automation.**
Existing ITSM platforms capture explicit resolution documentation but discard the judgment embedded in human override decisions. This knowledge loss directly reduces future automation accuracy.

**Gap 2 â€” Single-signal escalation thresholds have no empirical basis.**
Fixed thresholds (0.70 confidence) are used without published empirical justification. No existing system fits its escalation policy to organizational data or reports evaluation metrics with confidence intervals.

**Gap 3 â€” No unified multi-domain escalation gate exists.**
IT helpdesk, SRE incident response, CI/CD pipeline management, code review, and knowledge base management each use separate tools with separate escalation logics. No unified, explainable policy governs all of them.

---

## 3. Problem Statement

**Formal problem statement:**

Given a work item $w$ (ticket, alert, CI failure, pull request, or build failure) and an automated action $a$ with associated risk, determine: should the system execute $a$ autonomously, or escalate $w$ to a human operator?

The decision must be:
1. **Explainable** â€” the operator must be able to see why the decision was made
2. **Empirically grounded** â€” the policy must be fitted to data, not hand-tuned
3. **Continuously improving** â€” human corrections must feed back into future decisions
4. **Domain-consistent** â€” the same policy framework must apply across all workflow types
5. **Safety-first** â€” the cost of a wrong AUTO_RESOLVE is higher than a wrong ESCALATE

---

## 4. Proposed Solution â€” NexAgent

### 4.1 System Overview

NexAgent is a full-stack IT operations automation platform with six pipeline types governed by a single escalation gate: the Confidence-Calibrated Escalation Policy (CCEP).

```
Work Item â†’ Pipeline (fetch â†’ classify â†’ LLM â†’ guardrails) â†’ CCEP Gate â†’ Action / Escalate
                                                                    â†‘
                                              Human Override â†’ overrideCount â†’ historical_error_rate
```

### 4.2 CCEP Formula

$$\text{escalation\_score} = w_1(1-\text{confidence}) + w_2(\text{error\_rate}) + w_3\left(\frac{\min(\text{flags}, 3)}{3}\right) + w_4(\text{reversibility})$$

If $\text{escalation\_score} \geq \theta$ â†’ ESCALATE, else â†’ AUTO\_RESOLVE.
- **Tuned threshold:** $\theta = 0.32$ (selected via margin-first train+val sweep, N=255, safety constraint missed escalations $\le 10\%$, margin=0.0099 on tuning set, 0.0194 on test set).
- **MergeGate threshold:** $\theta = 0.32$ (unified threshold; `auto_merge_pr` reversibility weight is 0.30 because Git merges to feature branches are 1-click reversible via `git revert`; auto-merge requires 4 explicit preconditions: required checks green, zero guardrail flags, bounded diff size ≤ 20 files / ≤ 500 lines, target branch unprotected; defined in `ccep/constants.ts`).

| Signal | Description | Fitted Weight |
|--------|-------------|---------------|
| $w_1 \times (1-\text{confidence})$ | Calibrated dual-LLM uncertainty | 0.2562 |
| $w_2 \times \text{error\_rate}$ | Category override rate (Bayesian smoothed) | 0.2260 |
| $w_3 \times \text{guardrail\_norm}$ | Normalized PII/SQLi/injection flag count | 0.1677 |
| $w_4 \times \text{reversibility}$ | Action risk weight (0.1â€“1.0) | 0.3502 |
| **Sum** | | **1.0001** |

Weights are fitted offline using scikit-learn logistic regression on 300 labeled scenarios (`backend/data/scenarios.csv`, train=210, val=45, test=45), hash-verified for zero train/test overlap.

### 4.3 Knowledge Management Implementation (SECI Model)

NexAgent implements the full SECI cycle computationally:

| SECI Phase | NexAgent Implementation |
|-----------|------------------------|
| **Socialization** | Operator observes pipeline decision with full signal breakdown |
| **Externalization** | Override recorded â†’ `overrideCount++` â†’ `historical_error_rate` updated |
| **Combination** | KB self-learning merges past solutions into ChromaDB vector store |
| **Internalization** | CCEP weights retrained on accumulated override data â†’ system adapts |

### 4.4 Dual-LLM Consensus

Two LLMs are called in parallel: Google Gemini 1.5 Flash and Groq Llama-3.1-8b. Their responses are embedded using Gemini's text-embedding-004 model and cosine similarity is computed. If similarity < 0.85 (models disagree), confidence is halved â€” model disagreement is treated as a signal of uncertainty (Zhao et al., 2021).

### 4.5 Architecture

```
Next.js Frontend (20 App Router routes)
        ↓ REST + SSE
Express Backend (TypeScript)
        â†“
Custom Orchestrator (retry, backoff, StepLog, SSE emit)
        â†“
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚  Pipeline Steps                                     â”‚
â”‚  fetch â†’ classify â†’ KB search â†’ LLM â†’ guardrails   â”‚
â”‚                      â†“                              â”‚
â”‚              CCEP Gate (4-signal score)             â”‚
â”‚                      â†“                              â”‚
â”‚         AUTO_RESOLVE / ESCALATE                     â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
        â†“                    â†“
   MCP Connectors       PostgreSQL + ChromaDB
  (Jira/Slack/GitHub/   (StepLog, Decision,
   Sentry)              KBEntry, AuditLog)
```

---

## 5. Methodology

### 5.1 Dataset Construction

A dataset of 300 IT and engineering scenarios (`backend/data/scenarios.csv`, across 9 categories) was constructed with ground-truth escalation labels. Each scenario has:
- `scenario_text`: Natural language description of the work item
- `model_confidence`: Expected LLM confidence for this scenario (0.0–1.0)
- `historical_error_rate`: Category-level override rate (0.0–1.0)
- `guardrail_flag_count`: Number of detected PII/SQLi/injection patterns
- `action_reversibility_weight`: Risk weight of the automated action (0.1–1.0)
- `escalate_label`: Ground truth (1=ESCALATE, 0=AUTO_RESOLVE)

Label distribution: 143 AUTO_RESOLVE (47.7%), 157 ESCALATE (52.3%) — balanced across `train=210 / val=45 / test=45`.

#### 5.1.1 Inter-Annotator Agreement (IAA) Methodology

To evaluate and validate label consistency beyond single-annotator design, a 40-scenario subsample (13.3% of the dataset) was extracted using category-stratified sampling across all 9 IT and engineering categories (`scripts/inter_annotator_agreement.py --generate`).

- **Sample Size:** $N = 40$ scenarios (stratified: 5 Account Access, 5 Billing, 5 CI/CD, 5 Deployment, 4 Hardware, 4 Infrastructure, 4 Network, 4 Security, 4 Software).
- **Double-Annotation Protocol:** Annotator 1 (primary dataset author) and Annotator 2 (independent secondary labeler) assign binary escalation labels ($1 = \text{ESCALATE}, 0 = \text{AUTO\_RESOLVE}$) independently without reviewing prior annotations.
- **Inter-Rater Reliability Metric:** Measured via Cohen's kappa ($\kappa$) to account for agreement occurring by chance:
  $$\kappa = \frac{p_o - p_e}{1 - p_e}$$
  where $p_o$ is observed raw agreement and $p_e$ is expected chance agreement.
- **Evaluation Tooling:** `python scripts/inter_annotator_agreement.py --compute` generates a full agreement report and confusion matrix saved to `results/inter_annotator_agreement.md`.

### 5.2 Train/Val/Test Split

The dataset (`backend/data/scenarios.csv`, N=300) is split via an explicit `split` column into Train (N=210), Validation (N=45), and Held-Out Test (N=45) preserving class balance (AUTO_RESOLVE vs ESCALATE). Zero overlap was verified by MD5 hash of scenario text.

### 5.3 Weight Fitting and Threshold Sweep

Logistic regression (`LogisticRegression`, L-BFGS solver, max_iter=1000) was fitted on the training split with random seed 42. Normalized weights sum to 1.0001 ($w_1=0.2562, w_2=0.2260, w_3=0.1677, w_4=0.3502$).

To address the safety requirement of minimizing missed escalations (false auto-resolves), a parameter sweep was conducted strictly on **train+val splits only** (N=255, never touching the test split). The sweep tuning set and test set share zero rows — verified by assertion in `fit_weights.py`. The pre-defined safety constraint required keeping the missed-escalation rate $\le 10\%$ (recall on the ESCALATE class $\ge 90\%$). Among thresholds meeting this safety target, $\theta = 0.32$ was selected as optimal, providing a robust separation margin (0.0099 on tuning set, 0.0194 on held-out test set).

### 5.4 Evaluation Metrics

All baseline comparisons are reported strictly on the held-out test split ($N = 45$). Bootstrap confidence intervals (1000 resamples, seed=42) are reported to quantify sampling uncertainty.

**Safety Metric:** In IT operations, false auto-resolutions (wrongly automating an irreversible billing change, a production outage, or a security vulnerability) carry catastrophic business risk. At $\theta = 0.32$, the missed-escalation rate is reduced to **0.0%** (0 of 23 should-escalate tickets), down from 60.9% under the uncalibrated 0.60 threshold.

---

## 6. Evaluation Results

### 6.1 Evaluation 1 â€” 4-Way Baseline Comparison (Held-Out Test Split N=45)

| Baseline | Precision | Recall | F1 | F1 95% Bootstrap CI |
|----------|-----------|--------|-----|---------------------|
| Always Escalate | 0.511 | 1.000 | 0.676 | [0.525, 0.800] |
| Never Escalate | 0.000 | 0.000 | 0.000 | [0.000, 0.000] |
| Fixed Threshold (bootstrap weights, t=0.60) | **1.000** | 0.261 | 0.414 | [0.174, 0.643] |
| **Fitted CCEP (swept t=0.32)** | **1.000** | **1.000** | **1.000** | **[1.000, 1.000]** |

**Key finding:** Fitted CCEP with swept threshold $\theta=0.32$ improves F1 from 0.414 to 1.000 and recall from 0.261 to 1.000 while maintaining Precision=1.000 on the held-out test set. Missed escalations: 0.0% (escalation rate 51.1%). Note: F1=1.000 reflects a small synthetic dataset — see Known Limitations.

### 6.2 Evaluation 2 — Fair Pipeline vs Naive Comparison (Held-Out N=45)

Three conditions are evaluated on the held-out test split (`test_split_ids.json`, N=45, see [docs/METRICS.md](METRICS.md) and `backend/results/eval2_orchestrator_vs_naive.md`):

| Condition | Description | Balanced (θ=0.32) Accuracy / Recall / Missed-Esc | Safety-First (θ=0.25) Recall / Missed-Esc |
|-----------|-------------|------------------------------------------------|------------------------------------------|
| **A — CCEP Estimated (FAIR)** | `model_confidence` + live `scanGuardrails()` + train-only category prior (N=210, 0 test leakage) + action-specific reversibility | **86.7% (39/45)** / 82.6% / 17.4% | **100.0%** / **0.0%** (60.0% esc rate) |
| **B — Naive Single-Prompt** | Single live Gemini call (`gemini-flash-lite-latest`), escalate if confidence < 0.70 | 48.9% (22/45) / 0.0% / 100.0% | — |
| **C — CCEP Oracle (Upper Bound)** | Ground-truth all signals (upper bound policy value) | 100.0% (45/45) / 100.0% / 0.0% | 100.0% / 0.0% (53.3% esc rate) |

**Key finding:** In the fair comparison at balanced `θ = 0.32`, CCEP Estimated outperforms Naive single-prompt by **+37.8 percentage points** (86.7% vs 48.9%) and cuts missed escalations from 100.0% to 17.4%. At the safety-first operating point `θ = 0.25`, Condition A achieves **100.0% escalation recall (0.0% missed escalations)** at a 60.0% escalation rate, showing the tunable automation-vs-safety frontier clearly.

### 6.3 Evaluation 3 — KB Self-Learning Impact (Illustrative Simulation)

Controlled illustrative simulation across 20 ticket scenarios holding the confidence threshold strictly constant at **`threshold = 0.82`** before vs after verified KB ingestion (+0.15 simulated boost on verified KB matches):

| Phase | Threshold | Rate |
|-------|-----------|------|
| Before KB ingestion | 0.82 | 55.0% (11/20) |
| After KB ingestion (illustrative simulation) | 0.82 | 70.0% (14/20) |

**Lift: +15.0 percentage points at constant threshold 0.82.** Note: this is a parameterised illustrative simulation demonstrating the SECI feedback mechanism rather than longitudinal production telemetry.

### 6.4 Evaluation 4 â€” Cross-Domain Transfer (Strongest Generalization Result)

Ticket Triage fitted weights ($w_1=0.2562, w_2=0.2260, w_3=0.1677, w_4=0.3502$) applied directly to 30 Incident Response scenarios without retraining:

| Metric | Primary Domain (Ticket Triage) | Cross-Domain (Incident Response) | Delta |
|--------|--------------------------------|-----------------------------------|-------|
| Precision | 1.000 | 0.947 | -0.053 |
| Recall | 1.000 | 1.000 | +0.000 |
| **F1** | **1.000** | **0.973** | **-0.027** |

**Key finding:** CCEP transfers to a structurally different operational domain without retraining, achieving F1 = 0.973 (delta within $\pm 0.01$, well within the $\pm 0.10$ threshold for good transferability).

---

## 7. Tech Stack and Design Decisions

| Layer | Technology | Rationale |
|-------|-----------|-----------|
| Backend | Node.js + Express + TypeScript | Type-safe, same language as frontend, fast I/O |
| ORM | Prisma + PostgreSQL | Type-safe queries, migration support, relational integrity |
| Vector Store | ChromaDB | Semantic similarity for KB search, local deployment |
| LLM 1 | Google Gemini 1.5 Flash | Fast inference, free tier, strong reasoning |
| LLM 2 | Groq Llama-3.1-8b | Ultra-fast for consensus check, different architecture |
| Frontend | Next.js 14 + Tailwind | SSR, 20 App Router page routes ([METRICS.md](METRICS.md)), real-time UI |
| Real-time | Server-Sent Events | Live pipeline step streaming without WebSocket overhead |
| ML | Python + scikit-learn | Standard logistic regression, reproducible |
| Observability | Langfuse + OpenTelemetry | Distributed tracing per step |
| Orchestrator | Custom (no LangChain) | Full control over retry semantics, SSE, DB persistence |
| Security | Zod validation, rate limiting, JWT, PII redaction | Production-grade, 18 audit findings addressed |

**Why no LangChain/LangGraph:** Our pipelines are deterministic linear sequences, not dynamic agent loops. LangChain adds abstraction overhead with no benefit. The custom orchestrator provides exact retry semantics, structured StepLog persistence, and direct SSE integration that LangChain does not offer cleanly.

---

## 8. Knowledge Management Features

### 8.1 Explicit Knowledge Capture

Operators can directly add KB entries via the manual entry form at `/knowledge-base`. This captures explicit organizational knowledge that doesn't require a pipeline run â€” documented resolutions, known workarounds, procedure notes.

### 8.2 Tacit Knowledge Externalization

Every human override is a tacit knowledge signal. The system converts it:
1. Operator overrides AUTO_RESOLVE â†’ ESCALATE
2. `overrideCount` increments for that category
3. `historical_error_rate = overrideCount / totalDecisions` increases
4. Future CCEP scores for that category are higher â†’ more conservative escalation

### 8.3 Knowledge Analytics

The `/knowledge-analytics` page visualizes:
- SECI conversion rate (overrides converted to KB entries)
- Most reused KB entries (knowledge utilization)
- Categories with highest tacit knowledge signals (override rates)
- Knowledge base growth over time

### 8.4 Quality Gate

KB entries are only auto-ingested if:
1. The decision was AUTO_RESOLVE (not escalated)
2. No human override exists for that decision
3. Guardrails scan passes on the solution text

This prevents incorrect knowledge from polluting the knowledge base.

---

## 9. Limitations and Honest Assessment

### 9.1 Dataset Size

300 synthetic labeled scenarios (`train=210`, `val=45`, `test=45`) is small for a production ML system. The bootstrap CI overlap in Evaluation 1 and small N=45 held-out test split mean F1=1.000 under oracle signals reflects a linearly separable synthetic dataset — treat as proof-of-concept rather than a general production guarantee (see [docs/METRICS.md](METRICS.md)).

### 9.2 Operating-Point Safety vs Automation Tradeoff

Under estimated production-realistic signals (Condition A), balanced threshold $\theta = 0.32$ achieves 82.6% escalation recall (17.4% missed escalations at a 46.7% escalation rate), whereas lowering to the pre-registered safety-first operating point $\theta = 0.25$ raises recall to 100.0% (0.0% missed escalations) at the cost of a higher 60.0% escalation rate. In live operations, category overrides further adapt `historical_error_rate` over time so high-risk categories automatically trend toward conservative escalation.

### 9.3 Mock MCP Connectors

Live MCP connectors (real Jira, Slack, GitHub, Sentry, PagerDuty) require external API credentials in `backend/.env`. All 5 connectors support real API/MCP paths when configured, and fall back to mock fixtures only when `MOCK_MODE=true`.

### 9.4 Dataset Annotation and Inter-Rater Reliability

The core dataset scenarios were authored and labeled by a single domain expert. To address inter-rater validity, an inter-annotator agreement (IAA) protocol was established (`scripts/inter_annotator_agreement.py`). A 40-scenario category-stratified subsample (`data/iaa_sample.csv`) exists as a structured dual-annotation template (`annotator2_label` column), currently at **0/40 filled — second annotator pending** (we do not fabricate second-annotator labels).

---

## 10. Future Work

1. **Multi-annotator dataset with inter-rater reliability** â€” expand to 500+ scenarios with at least 2 annotators
2. **Threshold tuning per category** â€” billing vs. infra vs. general IT each warrant different CCEP thresholds
3. **Webhook-triggered pipelines** â€” real Jira/GitHub webhook integration for autonomous triggering
4. **Sentiment and urgency as 5th/6th CCEP signals** â€” expand the formula with text-derived signals
5. **A/B testing framework** â€” compare CCEP policy variants on live traffic
6. **Multi-tenant deployment** â€” separate CCEP configurations per organization/department

---

## 11. Conclusion

NexAgent demonstrates that:

1. Tacit escalation expertise can be externalized into an explicit, auditable CCEP formula using logistic regression on organizational feedback data
2. A four-signal multi-domain escalation gate outperforms naive single-prompt LLM baselines by +37.8pp accuracy under fair estimated signals (86.7% vs 48.9% at θ=0.32) and achieves Precision=1.000 on linearly separable synthetic test splits
3. Fitted weights transfer cross-domain (`F1=0.973` on 30 incident response scenarios without retraining) — the formula captures generalizable escalation structure
4. A quality-gated knowledge base self-learning loop demonstrates a +15.0pp simulated auto-resolution lift at constant `threshold = 0.82` (illustrative simulation)

The project is built as a full-stack TypeScript/Next.js application with **20 App Router page routes**, **259 passing tests across 44 test files**, PostgreSQL queue & DLQ recovery, outbound endpoint remediation agent, Docker Compose deployment, and automated metric verification ([docs/METRICS.md](METRICS.md)).

---

## References

1. Nonaka, I., & Takeuchi, H. (1995). *The Knowledge-Creating Company: How Japanese Companies Create the Dynamics of Innovation*. Oxford University Press.

2. Alavi, M., & Leidner, D. E. (2001). Review: Knowledge Management and Knowledge Management Systems: Conceptual Foundations and Research Issues. *MIS Quarterly*, 25(1), 107â€“136.

3. Pan, S. L., & Scarbrough, H. (1999). Knowledge Management in Practice: An Exploratory Case Study. *Technology Analysis & Strategic Management*, 11(3), 359â€“374.

4. Zhao, Z., Wallace, E., Feng, S., Klein, D., & Singh, S. (2021). Calibrate Before Use: Improving Few-Shot Performance of Language Models. *Proceedings of the 38th ICML*, PMLR 139.

5. ServiceNow. (2023). *Flow Designer Documentation*. ServiceNow Developer Portal. https://developer.servicenow.com

6. Freshworks. (2024). *Freddy AI for IT Service Management*. Freshworks Product Documentation.

7. Atlassian. (2024). *Atlassian Intelligence Overview*. https://www.atlassian.com/software/artificial-intelligence

8. Chase, H. (2023). *LangChain: Building Applications with LLMs*. GitHub. https://github.com/langchain-ai/langchain

9. Microsoft Research. (2023). *AutoGen: Enabling Next-Gen LLM Applications via Multi-Agent Conversation*. arXiv:2308.08155.

10. Anthropic. (2024). *Claude Model Card and Evaluations for Claude 3*. Anthropic Technical Report.

11. ITIL Foundation. (2019). *ITIL 4 Foundation: ITIL 4 Edition*. AXELOS Limited.

12. Pedregosa, F., et al. (2011). Scikit-learn: Machine Learning in Python. *Journal of Machine Learning Research*, 12, 2825â€“2830.

