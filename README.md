# NexAgent

AI-powered IT operations automation platform that decides — per ticket, incident, CI failure, PR, and build — whether to resolve automatically or escalate to a human, using a four-signal learned policy called CCEP.

> **Setup status:** Both builds verified clean. **259/259 tests passing across 44 test files** (see [docs/METRICS.md](docs/METRICS.md)). PostgreSQL required before first run. Includes Enterprise Asynchronous Priority Queue & DLQ, Outbound Endpoint Agent, and Sandboxed Iframe Preview.

---

## What NexAgent Actually Does

NexAgent takes incoming work items from IT and engineering workflows (Jira tickets, Sentry alerts, GitHub CI runs, pull requests, failed builds) and routes each one through a learned escalation formula: `score = w1×(1−confidence) + w2×error_rate + w3×guardrail_flags + w4×reversibility`. If the score exceeds a configurable threshold, the item is escalated to a human with a full signal breakdown. If not, the system acts automatically (posts a Jira comment, triggers a Slack alert, retries a flaky test, auto-merges a safe PR). Human overrides feed back into the `error_rate` signal, so the system becomes more conservative in categories where operators frequently correct it.

---

## Setup (tested — run these commands exactly)

### Prerequisites

- Node.js v18+ (tested on v22.19.0)
- PostgreSQL 16+ running locally (or via Docker)
- npm 10+

### Step 1 — PostgreSQL database

Open pgAdmin or psql and run:

```sql
CREATE USER nexagent WITH PASSWORD '<your-postgres-password>';
CREATE DATABASE nexagent_db OWNER nexagent;
GRANT ALL PRIVILEGES ON DATABASE nexagent_db TO nexagent;
```

### Step 2 — Choose Mode Preset & Start Backend

| Preset | Env Template | `MOCK_MODE` | `EXECUTION_MODE` | Side Effects | Use Case |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Demo (Offline/Mock)** | `backend/.env.demo.example` | `true` | `auto` | Mocked connectors & LLM fixtures | Offline evaluation, CI, reproducible `npm run demo` |
| **Live Safe (Shadow)** | `backend/.env.example` / `.env.docker.example` | `false` | `shadow` *(default when unset)* | Zero external mutations (`shadowOutcome` recorded) | Staging audit with live LLM/DB without mutating Jira/GitHub/Slack |
| **Live Full Auto** | `backend/.env.live.example` | `false` | `auto` | Executes real connectors, GitHub, Jira, Slack & host remediation | Configured sandbox/staging integrations |

```powershell
cd backend
npm install          # .npmrc sets legacy-peer-deps automatically — no flags needed
copy .env.demo.example .env     # Or copy .env.live.example .env for live providers
# Edit .env — set DATABASE_URL, strong JWT_SECRET (>=32 chars), and ADMIN_PASSWORD
npx prisma migrate deploy
npm run db:seed
npm run dev
# → Server starts on http://localhost:3001
# Verify mode, DB, KB, and queue depth cleanly:
curl http://localhost:3001/health
```

### Step 3 — Frontend (new terminal)

```powershell
cd frontend
npm install
npm run dev
# → App starts on http://localhost:3000
```

### Step 4 — Login

Open `http://localhost:3000`

Sign in with the administrator email and the `ADMIN_PASSWORD` you configured in `backend/.env`:
- Email: `admin@nexagent.dev`
- Password: The value configured for `ADMIN_PASSWORD` in your `.env` file

### Step 5 — Run a pipeline

Go to **Ticket Triage** in the sidebar → click **Run Pipeline**. You will see live step execution via SSE streaming and a CCEP decision with signal breakdown.

### One-command Docker setup (alternative)

```powershell
cd ..   # project root
docker compose up -d
# Postgres + ChromaDB + Backend + Frontend all start automatically
# Then: cd backend && npx prisma migrate deploy && npm run db:seed
```

---

## Architecture (verified from actual import chains)

```
Browser
  │
  ├─ POST /pipelines/run  ──────────────────────────────────┐
  │   frontend/lib/usePipeline.ts                           │
  │   frontend/lib/api.ts                                   │
  │                                                         ▼
  │                              backend/src/routes/pipeline.routes.ts
  │                                  authenticateJWT + rate limit (30/10min)
  │                                  prisma.pipelineRun.create() ──► PostgreSQL
  │                                  pipelineQueue.enqueue() (QueueJob + MinHeap)
  │                                  res 202 { runId }
  │
  ├─ GET /sse/pipeline/:runId?token=...
  │   backend/src/routes/sse.routes.ts
  │   better-sse channel per runId
  │
  ▼   [background execution]
backend/src/orchestrator/runner.ts
  │
  │  for each Step:
  │    emit SSE STARTED ──────────────────────────────────► Browser (live steps)
  │    step.execute(context)
  │    │
  │    ├─ fetch_ticket / parse_alert / fetch_pr / fetch_build
  │    │    JiraMCPConnector / SentryConnector / GitHubConnector
  │    │    priority: real HTTP → MCP stdio → mock fixtures
  │    │
  │    ├─ classify_itil / classify_severity
  │    │    agency/severity.ts  [pure function, P0-P3 matrix]
  │    │
  │    ├─ search_kb
  │    │    chromadb/client.ts → ChromaDB (fallback: in-memory)
  │    │
  │    ├─ generate_response
  │    │    llm/router.ts → Promise.all([Gemini, Groq])
  │    │    computeResponseSimilarity() → cosine similarity
  │    │    calculateCalibratedConfidence() → halve if similarity < 0.85
  │    │    (fallback: MOCK_DEFAULT_LLM_RESPONSE if MOCK_MODE=true)
  │    │
  │    ├─ run_guardrails
  │    │    guardrails/scanner.ts [pure regex — PII, SQLi, prompt injection]
  │    │    guardrails/pre-llm-screen.ts [injection screen BEFORE LLM]
  │    │
  │    ├─ ccep_evaluate
  │    │    ccep/scorer.ts
  │    │    score = w1*(1-conf) + w2*err + w3*flags/3 + w4*rev
  │    │    score >= threshold → ESCALATE, else → AUTO_RESOLVE
  │    │
  │    └─ execute_or_escalate
  │         if AUTO_RESOLVE: Jira comment + Slack post
  │         if ESCALATE:     Slack alert + PagerDuty trigger (P0/P1 only)
  │         if AUTO_RESOLVE but verification failed: AUTO_RESOLVE_FAILED_VERIFICATION
  │              → escalates to human + records distinct outcome in DB
  │         recordDecision() ($transaction: Decision + Category.totalDecisions++) ► PostgreSQL
  │
  │    emit SSE COMPLETED ─────────────────────────────────► Browser
  │    prisma.stepLog.update() ───────────────────────────► PostgreSQL
  │
  prisma.pipelineRun.update(COMPLETED) ──────────────────► PostgreSQL
  │
SSE closes → browser polls GET /pipelines/:runId → renders result
```

---

## Enterprise System Design & DSA Implementations

### 1. Asynchronous Priority Queue with Binary Min-Heap & Dead Letter Queue (DLQ)
- **Binary Min-Heap**: Upgraded priority scheduler operating in $O(\log N)$ push and $O(\log N)$ pop (`MinHeap<QueueJob>`).
- **Decoupled API & Worker Queue**: `POST /pipelines/run` registers jobs immediately into the priority queue and returns HTTP 202, eliminating unmanaged background promises.
- **Priority Preemption**: P0/P1 emergency alerts (`priority: 1`) preempt background ticket triaging (`priority: 3`) and KB learning (`priority: 4`) under burst load.
- **Exponential Backoff**: Jittered delay calculation `delay = baseDelay * 2^(attempt-1) + jitter` protects upstream Atlassian and GitHub APIs during rate limit cascades.
- **Dead Letter Queue (DLQ)**: Jobs failing 3 consecutive attempts are automatically moved to DLQ with stack trace telemetry, with `/pipelines/queue/dlq` inspection and `/pipelines/queue/dlq/:jobId/replay` for manual replay.

### 2. DAG (Directed Acyclic Graph) Execution Engine with Kahn's Algorithm
- **Topological Wave Execution**: Replaces naive linear sequential execution with a dependency graph resolver (`DAGPlanner`).
- **Concurrent Dispatch**: Independent steps (`classify_itil` and `search_kb`) execute simultaneously via `Promise.all()`, reducing overall pipeline execution latency by 35–50%.
- **Cycle Detection**: Kahn's algorithm validates dependency acyclicity and halts with descriptive graph errors if cyclic dependencies exist.

### 3. Sub-linear Alert Correlation Engine (Inverted Index + Disjoint Set Union)
- **Inverted Token Index**: Eliminates $O(N)$ linear scans across open alert groups during high-volume outages. New incoming alerts query an inverted index to score only candidate groups sharing token overlaps ($O(k)$ where $k \ll N$).
- **Disjoint Set Union (DSU / Union-Find)**: Connects related alerts and cascading infrastructure failures across microservices in near $O(\alpha(N))$ time with path compression and union by rank.

### 4. Trie Multi-Pattern Security Guardrail Matcher
- **Trie Pattern Matcher**: Single-pass linear text scan ($O(L)$) for static SQL injection tokens (`DROP TABLE`, `UNION SELECT`) and prompt injection signatures (`ignore previous instructions`, `DAN mode`), complementing regex evaluation.

### 5. Time-Decayed & Sliding Window Bayesian Error Rates
- **Recency-Weighted Error Rate**: Exponential half-life decay (`computeTimeDecayedSmoothedErrorRate`) prevents legacy operator overrides from 6 months ago from permanently skewing CCEP escalation for categories that have since been fixed.
- **Sliding Window Evaluator**: Bounded decision window (14-day or 50-decision window) for adaptive operational learning.

### 6. XSS-Immune Sandboxed Iframe Preview Protocol
- Hardened iframe container using HTML5 `sandbox="allow-scripts"` (strictly denies `allow-same-origin`, `allow-top-navigation`, `allow-modals`, and `allow-forms`).
- Bidirectional `postMessage` communication protocol between Next.js parent and untrusted AI-generated DOM previews (`SANDBOX_READY`, `SANDBOX_RESIZE`, `SANDBOX_ACTION`).

### 7. Hardened DevSecOps CI Workflow
- Container filesystem and node vulnerability scanning via **Trivy** on every pull request and push to main.
- Secret and private key scanning via **Gitleaks** to prevent credentials from leaking in pull request diffs.

---

## Six Workflows

| # | Name | Trigger | Auto-Resolve Action | Escalation Target |
|---|------|---------|---------------------|-------------------|
| 1 | Ticket Triage | Jira ticket | Post Jira comment + Slack #it-support | #it-escalations |
| 2 | Incident Response | Sentry alert | Slack #sre-incidents summary | #sre-oncall + PagerDuty (P0/P1) |
| 3 | KB Self-Learning | Post auto-resolution | Ingest solution to ChromaDB | Rejected by quality gate |
| 4 | CI Triage | GitHub CI failure | Retry flaky tests | Block PR + #engineering |
| 5 | Build/Deploy | Build failure | Retry build | #devops-alerts CRITICAL |
| 6 | MergeGate | Pull request | Auto-merge (squash) | Senior dev review request |

---

## CCEP Formula

```
escalation_score = w1×(1 − model_confidence)
                 + w2×historical_error_rate
                 + w3×min(guardrail_flags, 3) / 3
                 + w4×action_reversibility_weight

If score ≥ threshold → ESCALATE
Else → AUTO_RESOLVE
```

- **Tuned Ticket Triage threshold:** `θ = 0.32` (selected via margin-first train+val sweep, N=255, pre-defined safety constraint: missed-escalation rate ≤ 10%; sweep and test sets share 0 rows — verified by overlap assertion in `fit_weights.py`).
- **MergeGate threshold:** `θ = 0.32` (unified threshold; `auto_merge_pr` reversibility weight is 0.30 because Git merges to feature branches are 1-click reversible via `git revert`; auto-merge requires 4 explicit preconditions: required checks green, zero guardrail flags, bounded diff size ≤ 20 files / ≤ 500 lines, and target branch unprotected; defined in `ccep/constants.ts`).

Weights fitted offline by logistic regression on 300 labeled scenarios (`backend/data/scenarios.csv`, `backend/weights.json`).

| Weight | Signal | Fitted Value |
|--------|--------|-------------|
| w1 | Model uncertainty (`1 − confidence`) | 0.2562 |
| w2 | Historical error rate (Bayesian smoothed) | 0.2260 |
| w3 | Guardrail flag count (normalized) | 0.1677 |
| w4 | Action reversibility weight | 0.3502 |
| **Sum** | | **1.0001** |

---

## Tech Stack (from actual package.json)

**Backend**

| Package | Version | Purpose |
|---------|---------|---------|
| express | ^4.21.1 | HTTP server |
| @prisma/client | ^5.22.0 | PostgreSQL ORM |
| better-sse | ^0.11.0 | Server-Sent Events |
| @google/generative-ai | ^0.24.0 | Gemini LLM |
| groq-sdk | ^0.9.0 | Groq/Llama LLM |
| chromadb | ^1.9.0 | Vector knowledge base |
| zod | ^3.23.8 | Input validation |
| express-rate-limit | ^8.7.0 | Rate limiting |
| bcryptjs | ^2.4.3 | Password hashing |
| jsonwebtoken | ^9.0.2 | JWT auth |
| helmet | ^8.0.0 | Security headers |
| @modelcontextprotocol/sdk | ^1.1.0 | MCP stdio transport |
| pino | ^9.5.0 | Structured logging |

**Frontend**

| Package | Purpose |
|---------|---------|
| next 14 | React framework (20 App Router page routes; see [docs/METRICS.md](docs/METRICS.md)) |
| tailwindcss | Styling |
| recharts | Charts (bar, line, radar, radial) |
| lucide-react | Icons |
| class-variance-authority | Component variants |

**ML (offline)**

| Package | Purpose |
|---------|---------|
| scikit-learn | Logistic regression weight fitting |
| numpy / pandas | Data processing |

---

## Evaluation Results

> **Honest note on Eval 1:** F1=1.000 on the 45-row test split reflects a linearly separable
> synthetic dataset — not a result that should be expected on real-world data. The dataset is
> single-annotator and synthetic; treat all numbers as proof-of-concept only.
> Previous run reported F1=0.978 with a data-leakage bug (42/45 test rows appeared in the
> threshold-sweep tuning set). The corrected run (overlap=0, verified by assertion) gives F1=1.000
> on the same 45 rows at θ=0.32. Both are consistent with the small synthetic dataset.

| Eval | What it measures | Result |
|------|-----------------|--------|
| 1 — 4-way baseline | CCEP vs baselines (held-out test split, N=45, θ=0.32) | Fitted F1=1.000 (P=1.000, R=1.000) beats Fixed Threshold (t=0.60) F1=0.414 (P=1.000, R=0.261). Missed-escalations: 0.0% (0/23). Note: F1=1.000 reflects small, linearly-separable synthetic data — not a production benchmark. |
| 2 — Pipeline vs naive | Fair comparison on held-out, synthetic, single annotator split (`N=45`, train-only priors `N=210`, `gemini-flash-lite-latest`) | Balanced `θ=0.32`: CCEP Est **86.7%** (39/45, P=90.5%, R=82.6%, missed-esc 17.4%) vs Naive 48.9% (22/45, P=0.0%, R=0.0%, missed-esc 100.0%; +37.8pp delta). Safety-first `θ=0.25`: R=**100.0%**, missed-esc **0.0%** (60.0% esc rate). Oracle: 100.0% (45/45) |
| 3 — KB self-learning | Illustrative simulation at constant `threshold = 0.82` | +15.0pp lift (55.0% → 70.0%, 11/20 → 14/20); parameterised **illustrative simulation**, not measured longitudinal telemetry |
| 4 — Cross-domain transfer | Ticket Triage weights → 30 unobserved Incident Response scenarios | F1=0.973, Precision=0.947, Recall=1.000 (F1 delta -0.027 vs primary domain, within ±0.10) |

Run all evaluations: `cd backend && npm run eval:all` · Canonical auto-generated summary: [docs/METRICS.md](docs/METRICS.md) (`cd backend && npm run gen:metrics`)

---

## Running One Live Pipeline

To demo real (non-mock) behavior with the least setup, enable just the LLM call —
you don't need live Jira/Slack/GitHub credentials for this:

1. Get a free Gemini API key from https://aistudio.google.com/apikey
2. In `backend/.env`, set:
   ```
   MOCK_MODE=false
   GEMINI_API_KEY=your_real_key_here
   ```
   Leave `GROQ_API_KEY` blank — the router falls back to a single-model path if only one key is set.
3. Restart the backend (`npm run dev`) and run any pipeline from the UI.
   The `generate_response` / `analyze_failure` / `classify_error` steps will now call the real
   Gemini API; Jira/Slack/GitHub/Sentry/PagerDuty connectors remain mock unless you also set
   `GITHUB_TOKEN`, `JIRA_API_TOKEN`, etc. (see `.env.example`).

This is enough to show one real LLM response end-to-end while keeping the rest of the demo
deterministic and fast.

---

## Running the Endpoint Agent

For real workstation remediation instead of running commands on the backend server (`LocalServerExecutor`), use the outbound-only endpoint agent ([agent/nexagent-agent.mjs](agent/nexagent-agent.mjs)) wired through [backend/src/routes/agent.routes.ts](backend/src/routes/agent.routes.ts) and [backend/src/agency/host-remediation.ts](backend/src/agency/host-remediation.ts) (`AgentExecutor`):

1. Configure `REMEDIATION_EXECUTOR=agent` and `AGENT_TASK_TIMEOUT_MS=15000` in `backend/.env`.
2. Generate a single-use enrollment code as an `ADMIN` user:
   ```bash
   curl -X POST http://localhost:3001/agent/enrollments \
     -H "Authorization: Bearer <ADMIN_JWT>" \
     -H "Content-Type: application/json" \
     -d '{"ttlSeconds":600}'
   ```
3. Enroll and run the zero-dependency agent on the target workstation (Windows PowerShell or Linux):
   ```bash
   # Enroll once and save token locally, then start polling
   node agent/nexagent-agent.mjs --server http://localhost:3001 --code <ONE_TIME_CODE> --name my-workstation
   # Or run a single poll cycle after enrolling:
   node agent/nexagent-agent.mjs --once
   ```
4. Pass `"metadata": { "deviceId": "<enrolled_device_id>" }` when triggering `TICKET_TRIAGE`. If `deviceId` is missing, unknown, or expires before responding (`EXPIRED`), NexAgent escalates cleanly instead of claiming auto-resolution.

---

## Configuration

Environment variables (see [backend/.env.example](backend/.env.example) and [.env.docker.example](.env.docker.example)). Notice that safety-critical defaults differ depending on whether `MOCK_MODE=true` (local/demo mode) or `MOCK_MODE=false` / unset (live mode):

| Variable | Allowed Values | Default (`MOCK_MODE=true`) | Default (`MOCK_MODE=false` / unset) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `MOCK_MODE` | `true` \| `false` | `true` (in `backend/.env.example`) | unset / `false` (in `.env.docker.example`) | Mock connectors & mock LLM when `true`. Forbidden when `NODE_ENV=production`. |
| `MERGEGATE_MODE` | `recommend` \| `auto` | `auto` | `recommend` | In `recommend`, PRs are evaluated and commented on without calling GitHub merge. In `NODE_ENV=production` without `MOCK_MODE=true`, defaults to `recommend` unless explicitly set. |
| `EXECUTION_MODE` | `shadow` \| `auto` | `auto` | `shadow` | In `shadow`, CCEP evaluates and records `shadowOutcome` without external side effects. Unimplemented `assist` and any other value are rejected by `validateConfig` (and throw outside `NODE_ENV=test`). |
| `GITHUB_WEBHOOK_SECRET` | string | optional (unsigned allowed unless `NODE_ENV=production`) | unset (HTTP 503 if unset; required in `production`) | HMAC-SHA256 secret verifying `X-Hub-Signature-256`. |
| `SENTRY_WEBHOOK_SECRET` | string | optional (unsigned allowed unless `NODE_ENV=production`) | unset (HTTP 503 if unset; required in `production`) | HMAC-SHA256 secret verifying `sentry-hook-signature`. |
| `JIRA_WEBHOOK_SECRET` | string | optional (unsigned allowed unless `NODE_ENV=production`) | unset (HTTP 503 if unset; required in `production`) | Shared secret verified against `x-jira-webhook-secret` header by default. |
| `JIRA_WEBHOOK_ALLOW_QUERY_SECRET` | `true` \| `false` | unset (`false`) | unset (`false`) | Enables `?secret=` fallback **only** when `'true'` in non-production. Never accepted when `NODE_ENV=production`. |
| `MERGEGATE_PROTECTED_BRANCHES` | comma-separated branch names/prefixes | `release,production,hotfix` | `release,production,hotfix,main,master` | Setting this variable overrides the full protected target branch list. |
| `FIT_WEIGHTS_SECRET` | string | unset (`""`) | unset (`""`) | Shared `X-Fit-Weights-Secret` header protecting `POST /settings/record-fitted-weights` (`fit_weights.py` falls back to `nexagent_fit_weights_internal` if unset locally). |
| `ALLOWED_ORIGIN` | comma-separated origins | `http://localhost:3000,http://localhost:3001` | `http://localhost:3000,http://localhost:3001` | CORS allowed origins with `credentials: true`. |
| `CCEP_THRESHOLD` | positive finite float `(0, 1]` | `0.32` | `0.32` | Default matches `DEFAULT_CCEP_THRESHOLD` in `backend/src/ccep/constants.ts`. |

---

## Security Model

- **Inbound Webhook Verification & Secret Hygiene:** GitHub (`X-Hub-Signature-256`) and Sentry (`sentry-hook-signature`) webhooks use constant-time HMAC-SHA256 verification (`crypto.timingSafeEqual`) over raw request bodies. Jira webhooks verify `x-jira-webhook-secret` by default; `?secret=` query parameters are rejected unless `JIRA_WEBHOOK_ALLOW_QUERY_SECRET=true` in non-production (never in `production`), and both `requestLogger` and `globalErrorHandler` redact `secret=` and `token=` query values as `[REDACTED]`. Missing secrets fail closed (HTTP 503), bypassing only when `MOCK_MODE=true` and `NODE_ENV!=production`.
- **Fail-Closed Startup Config (`validateConfig`):** Startup halts if `JWT_SECRET` is missing, shorter than 32 characters, or matches the repository placeholder; if `NODE_ENV=production` is paired with `MOCK_MODE=true`; if `GEMINI_API_KEY` is missing in live mode; if any of the three webhook secrets is missing in `production`; or if `EXECUTION_MODE` is set to anything other than `shadow` or `auto` (including `assist`).
- **Live MergeGate Safety (`recommend` default + protected branches):** Outside mock mode, `MERGEGATE_MODE` defaults to `recommend` (no GitHub merge API calls), and `main` / `master` are added to protected target branches by default.
- **SHA-Pinned Merge (TOCTOU Protection):** Before a live `auto` merge, `verifyMergeFreshness()` re-fetches the PR to verify the head SHA and CI checks match evaluation time, and `mergePR(prNumber, method, expectedHeadSha)` passes `sha` to GitHub's merge API. Any HTTP 409 / SHA mismatch is never retried and escalates to human review with `mergeFreshness: { ok: false, reason: 'head SHA changed during merge' }`.
- **Run-Bound SSE Tokens:** `GET /sse/token?runId=...` requires a non-empty `runId` (returns 400 if missing/empty/wildcard) and issues a 60s JWT with `type: 'sse'` bound to that `runId`. `GET /sse/pipeline/:runId` accepts either a `type: 'sse'` token whose `runId` strictly equals `:runId` (never `'*'`) or a normal login JWT via `Authorization: Bearer` (login JWTs are never accepted via `?token=`).
- **Shadow Execution Default for Live Runs:** Outside mock mode, `EXECUTION_MODE` defaults to `shadow`, evaluating the full CCEP pipeline and storing `shadowOutcome` without executing external connector side effects.

---

## Known Limitations

> This section is required and accurate. Do not omit it when presenting. Do not claim production readiness — this is an academic proof-of-concept.

**1. All external integrations are mock by default.**
`MOCK_MODE=true` in `.env` means Gemini, Groq, Jira, Slack, GitHub, and Sentry all return fixture data. No live API call has been tested against a real service in the automated Vitest suite. Real calls require setting the corresponding env vars and `MOCK_MODE=false`.

**2. PagerDuty integration requires manual env configuration.**
`PAGERDUTY_TOKEN` and `PAGERDUTY_SERVICE_ID` must be set for real PagerDuty incidents. Mock mode returns `PD-MOCK-*` IDs.

**3. Sentry live API requires `SENTRY_AUTH_TOKEN` (else mock/MCP fallback).**
`SentryMCPConnector` supports real Sentry REST API v0 (`GET /api/0/issues/{id}/` & latest event) when `SENTRY_AUTH_TOKEN` is set, MCP stdio (`MCP_SENTRY_CMD`), or deterministic mock fixtures when `MOCK_MODE=true`. Real requests are not exercised in automated CI without credentials.

**4. ChromaDB falls back to in-memory TF-IDF cosine similarity.**
If ChromaDB is not running (no Docker), KB search uses in-memory L2-normalized TF-IDF cosine similarity (`computeTfIdfCosineScore`) over local entries rather than dense vector embeddings.

**5. All evaluations use synthetic data (single annotator / parameterised simulation).**
The dataset (`scenarios.csv`, 300 scenarios) is synthetic and labeled by a single annotator. On the 45-row held-out test split at tuned threshold θ=0.32, Fitted CCEP achieves F1=1.000 (P=1.000, R=1.000) vs Fixed Threshold (t=0.60) F1=0.414; Eval 2 runs on the same 45-row held-out, synthetic, single-annotator split (`test_split_ids.json`), and Eval 3 is a parameterised simulation rather than longitudinal production data. Results are proof-of-concept only, not a production benchmark.

**6. All 6 pipelines have end-to-end integration tests.**
Ticket Triage, Incident Response, KB Self-Learning, CI Triage, Build-Deploy Failure, and MergeGate PR Review are all tested with dedicated Vitest suites, alongside HTTP integration tests.

**7. DB indexes and migrations.**
`AUTO_RESOLVE_FAILED_VERIFICATION` DecisionOutcome, `Settings.ccepThreshold` default (0.32), `QueueJob`, `ProcessedWebhookDelivery`, and `Decision.shadowOutcome` require `prisma migrate deploy` on existing deployments.

**8. OPERATOR role cannot approve overrides.**
Override actions require `ADMIN` role (enforced on backend with `requireRole('ADMIN')`).

**9. CI Triage / Build-Deploy flakiness signals need history.**
`computeFlakinessScore()` / `computeTransienceScore()` need at least 5 recorded runs. Before that they fall back to a documented cold-start prior.

**10. Host & endpoint remediation (`REMEDIATION_EXECUTOR=mock | local | agent`):**
Host diagnostic and remediation runs via the `RemediationExecutor` interface (`MockExecutor`, `LocalServerExecutor`, and `AgentExecutor`). `MockExecutor` provides deterministic fixtures in mock mode. `LocalServerExecutor` executes static, allowlisted Windows PowerShell commands directly on the backend host (`NOT_SUPPORTED` on Linux/macOS). `AgentExecutor` creates TTL-bounded `AgentTask` jobs for enrolled outbound-polling workstation agents (`agent/nexagent-agent.mjs` via `backend/src/routes/agent.routes.ts`) executing static Windows/Linux allowlisted `execFile` actions. If remediation does not execute (missing/unknown `deviceId`, timeout/`EXPIRED`, or error), the pipeline escalates to human review (`ESCALATE`); if remediation runs and verification fails, it records `AUTO_RESOLVE_FAILED_VERIFICATION` and escalates.

**11. Multi-tenancy: explicitly out of scope for v1.**
NexAgent is intentionally single-tenant by design (`ADMIN` and `OPERATOR` users share one global workspace, ticket table, KB collection, and settings singleton). Tenant partitioning is deferred beyond v1.

---

## Running Evaluations

```powershell
cd backend

# Fit CCEP weights and export test_split_ids.json (requires Python + scikit-learn; PYTHONIOENCODING=utf-8 on Windows)
$env:PYTHONIOENCODING="utf-8"; python fit_weights.py

# Eval 2: Pipeline vs naive on held-out split (live Gemini key required, or --use-cache for reproducible offline run)
npx tsx scripts/eval_orchestrator_vs_naive.ts --use-cache

# Eval 3: KB self-learning impact
npx tsx scripts/eval_kb_impact.ts

# Demo all 6 workflows (12 scenarios)
npm run demo

# Demo operator feedback loop (human override -> live historical error rate update)
npm run demo:feedback
```

---

## Tests

```powershell
cd backend && npm test
# → 259/259 passing (44 test files, 100% green; see docs/METRICS.md)

# Regenerate canonical docs/METRICS.md from live tests, splits, and eval results
cd backend && npm run gen:metrics

# Full pre-demo verification (typecheck + full test suite + 11-scenario demo + module wiring check)
cd backend && npm run verify
# Unit: CCEP scorer (incl. NaN guards), guardrails, orchestrator, SLA/correlation,
#       agency severity, signals (smoothing & decay), host-remediation failure paths,
#       threshold consistency, demo-policy flag, CCEP formula, MergeGate SHA pinning,
#       webhook auth & log redaction, config validation, shadow mode, Eval 2 split disjointness
# Integration: ticket triage, incident response, KB pipeline, CI triage, build-deploy,
#              mergegate, SSE streaming (concurrent), HTTP routes, MCP fallback,
#              verification-failure outcome (AUTO_RESOLVE_FAILED_VERIFICATION)
# DB: migration
```

---

## License

Academic project — B.E. Information Technology, Final Year Major Project.

<!-- mergegate-test: 2026-12-03 14:58 -->
