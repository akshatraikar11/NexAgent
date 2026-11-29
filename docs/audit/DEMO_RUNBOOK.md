# NexAgent Local Demo Runbook

Step-by-step guide to running the NexAgent platform demo locally against PostgreSQL with deterministic `MOCK_MODE=true` execution.

> **Security note:** Never place real API keys, database passwords, or `ADMIN_PASSWORD` values in git-tracked files. Configure secrets locally in `backend/.env` only.

---

## 1. Prerequisites & Environment

1. Ensure **Node.js 18+**, **npm 10+**, and **PostgreSQL 16+** are running locally (`localhost:5432`, or start Postgres via Docker Compose).
2. Create `backend/.env` from `backend/.env.example` and configure:
   - `DATABASE_URL` pointing to your local Postgres database (e.g. `nexagent_db`).
   - `JWT_SECRET` set to a random 64-character hex string (must be >= 32 characters and not the repository default).
   - `ADMIN_PASSWORD` set to a strong local demo password.
   - `MOCK_MODE=true` (sets `EXECUTION_MODE` default to `auto` and `MERGEGATE_MODE` default to `auto` for deterministic offline demos).
   - `CCEP_THRESHOLD=0.32`.

---

## 2. Database Migration & Seed

Run from `backend/`:

```powershell
cd backend
npm install
npx prisma migrate deploy
npm run db:seed
```

`npm run db:seed` upserts the `ADMIN` account (`admin@nexagent.dev` / `admin@nexagent.ai` with the password from `ADMIN_PASSWORD`) and seeds the standard `Category` records (`IT_SUPPORT`, `BILLING`, `INFRASTRUCTURE`, `SECURITY`, `GENERAL`) used by the `historicalErrorRate` feedback loop.

---

## 3. Pre-Flight Verification

Run the single verification command from `backend/`:

```powershell
cd backend
npm run verify
```

This runs `tsc --noEmit && vitest run && tsx scripts/demo_all_workflows.ts` and confirms typechecking, all Vitest suites, and all 11 workflow demo scenarios pass.

---

## 4. Start Backend & Frontend

**Terminal 1 — Backend (`http://localhost:3001`):**

```powershell
cd backend
npm run dev
```

**Terminal 2 — Frontend (`http://localhost:3000`):**

```powershell
cd frontend
npm install
npm run dev
```

---

## 5. Interactive UI Walkthrough

### Step A — Sign in

1. Open `http://localhost:3000/login`.
2. Sign in as `admin@nexagent.dev` using the `ADMIN_PASSWORD` configured in `backend/.env` (`ADMIN` role is required for decision overrides).

### Step B — Run Ticket Triage (Routine Auto-Resolve vs Risky Escalation)

1. Navigate to **Ticket Triage** (`/triage`) in the sidebar and keep **Demo Scenarios** selected.
2. **Routine ticket (auto-resolve):**
   - Enter Key `JIRA-104`, Title `Password Reset — Standard User Account`, Description `Employee forgot Windows AD password. Requires standard IT password reset via service desk.` (or select the `JIRA-101` VPN preset; note `JIRA-101` runs host remediation verification).
   - Click **Run Pipeline**.
   - Observe live step execution streamed over run-bound SSE (`/sse/token?runId=...` → `/sse/pipeline/:runId?token=...`): `fetch_ticket` → `classify_itil` + `search_kb` → `generate_response` → `run_guardrails` → `ccep_evaluate` → `execute_or_escalate`.
   - With `MOCK_MODE=true`, high model confidence and low reversibility (`jira_comment`) keep the CCEP score below `θ = 0.32`, producing **`AUTO_RESOLVE`**.
3. **Risky ticket (escalation):**
   - Select the **`JIRA-102` — Double Charged Billing Dispute** preset (`BILLING`, high priority financial refund).
   - Click **Run Pipeline**.
   - Observe the lower confidence, higher `historicalErrorRate`, and higher reversibility push the CCEP score above `θ = 0.32`, producing **`ESCALATE`**.

### Step C — Override a Decision & Observe Error Rate Change

1. Navigate to **Approvals Queue** (`/approvals`).
2. Click the escalated `JIRA-102` decision to inspect its CCEP signal breakdown (`w1..w4` contributions).
3. Click an override action (e.g., **Override → Auto-Resolve** or **Confirm Escalate**, calling `POST /decisions/:id/override`).
   - The backend creates a `HumanOverride` record, increments `Category.overrideCount` for that ticket's category, writes an `AuditLog` entry, and emits an `OVERRIDE` notification.
4. Navigate to **Operations Dashboard** (`/dashboard`) or **KM Analytics** (`/knowledge-analytics`) to see the updated per-category error rate (`overrideCount / totalDecisions`).
5. Re-running Ticket Triage on the same category now feeds the higher live `historicalErrorRate` into `w2 × historical_error_rate` in `ccep_evaluate` (viewable on **CCEP Explainability** at `/ccep`, or reproducible via CLI with `cd backend && npm run demo:feedback`).

---

## 6. What Is Mock vs Live (`MOCK_MODE=true`)

| Component | Behavior when `MOCK_MODE=true` | Behavior when `MOCK_MODE=false` |
| :--- | :--- | :--- |
| **PostgreSQL (`Prisma`)** | **Live** — persists `PipelineRun`, `StepLog`, `Decision`, `HumanOverride`, `Category`, `AuditLog`, `QueueJob`, `ProcessedWebhookDelivery`. | **Live** — same database persistence. |
| **Auth / RBAC / SSE Tokens** | **Live** — JWT login cookies/headers (`httpOnly` + `Bearer`), `ADMIN`/`OPERATOR` RBAC, run-bound 60s SSE JWTs. | **Live** — same auth & SSE enforcement. |
| **CCEP Scorer & Guardrails** | **Live** — real logistic-regression `weights.json` (`θ = 0.32`), pre-LLM screen, regex/Trie guardrail scan, preconditions. | **Live** — same policy evaluation. |
| **LLM Router (`Gemini` / `Groq`)** | **Mock** — deterministic fixture responses & confidences (`MOCK_TRIAGE_RESPONSES`). | **Live** — calls Gemini API (+ Groq dual-model consensus if `GROQ_API_KEY` set). |
| **Jira Connector** | **Mock** — typed fixtures (`JIRA-101`..`JIRA-108`) and mock comment IDs. | **Live** if `JIRA_BASE_URL` / `JIRA_EMAIL` / `JIRA_API_TOKEN` set (else MCP/mock fallback). |
| **Slack Connector** | **Mock** — mock channel message/alert responses. | **Live** if `SLACK_BOT_TOKEN` set (else MCP/mock fallback). |
| **GitHub Connector** | **Mock** — fixtures (`PR-42`, `PR-99`, `RUN-1001`, `BUILD-501`, etc.); `MERGEGATE_MODE` defaults to `auto` (mock merge only). | **Live** if `GITHUB_TOKEN` + `GITHUB_REPO` set; `MERGEGATE_MODE` defaults to `recommend`, `main`/`master` protected, merge pinned to `expectedHeadSha` (409 escalates). |
| **PagerDuty Connector** | **Mock** — returns `PD-MOCK-*` incident IDs. | **Live** if `PAGERDUTY_TOKEN` + `PAGERDUTY_SERVICE_ID` set. |
| **Sentry Connector** | **Mock** — fixture alerts (`INC-8891`, `INC-7702`); no real Sentry REST HTTP integration. | **MCP stdio / Mock** — no direct Sentry REST HTTP path. |
| **ChromaDB RAG** | **Live if running / In-Memory fallback** — falls back to in-memory keyword store when ChromaDB (`localhost:8000`) is unreachable. | **Live if running / In-Memory fallback**. |
| **Host Remediation** | **Mock (`MockExecutor`)** when `MOCK_MODE=true` (or `LocalServerExecutor` allowlisted PowerShell checks on Windows if configured). | **Server-local (`LocalServerExecutor`)** static allowlist on Windows only; `AgentExecutor` is an unimplemented stub. |
| **Execution Side Effects** | `EXECUTION_MODE` defaults to `auto` (mocked connectors). | `EXECUTION_MODE` defaults to `shadow` (evaluates & records `shadowOutcome` without external side effects). |
