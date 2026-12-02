# Completion Status — v1.1 (product/v1.1)

> Self-assessment. Numbers come from commands run in this session; raw outputs are in `docs/evidence/`.
> A real customer pilot is required to validate production readiness.

## Evidence links

| Artifact | Path |
|---|---|
| Vitest JSON (286 tests, 49 files) | `docs/evidence/vitest-v1.1.json` |
| Coverage summary (85.82% stmts / 80.58% branches) | `docs/evidence/coverage/coverage-summary.json` |
| Real-data Eval 5 JSON (N=2,000 + N=60 Gemini) | `docs/evidence/real_eval_results.json` |
| OpenAPI spec | `docs/openapi.json` |
| Threat model | `docs/THREAT_MODEL.md` |
| Performance notes | `docs/PERFORMANCE.md` |

## Part A — Remaining fixes

| Item | Status | Evidence |
|---|---|---|
| A1 Prisma `binaryTargets` (native, debian, windows) | DONE | `prisma/schema.prisma`; commit `4d1d111` |
| A1 `.nvmrc` node 22, `engines`, pinned TypeScript 5.9.3 | DONE | `.nvmrc`, `backend/package.json` |
| A1 `gen-metrics.ts` reads evidence JSON, fails if missing | DONE | `scripts/gen-metrics.ts` |
| A2 `verify-package.ts` archive guard | DONE | `scripts/verify-package.ts`; commit `f820f81` |
| A2 Production boot guard FIT_WEIGHTS_SECRET | DONE | `src/config/index.ts` + tests |
| A2 Credential rotation runbook | DONE | `docs/runbooks/rotate-credentials.md` |
| A3 Annotator2 template (60 rows, blank) | DONE | `data/annotator2_template.csv` |
| A3 Cohen's kappa when filled | DONE | `scripts/inter_annotator_agreement.py --compute` |
| A3 Second annotator labels | PENDING-HUMAN | Recruit annotator; fill `data/annotator2_template.csv` |
| A4 Demo 12/12 strict, no OR-pass | DONE | Demo run evidence; commit `859fc7e` |
| A5 Docs 12/12, archival headers, dockerignore | DONE | commit `8cf6aed` |

## Part B — Product readiness

| Item | Status | Notes |
|---|---|---|
| B1 Organization/Membership schema + orgId on 7 tables | DONE | Expand-phase migration; commit `8e591a6` |
| B1 Org-scoped JWT, routes, isolation suite (10 tests) | DONE | `tests/integration/org-isolation.test.ts` |
| B1 Prisma RLS (Postgres row-level security) | DONE | Migration `20261202090000_rls_and_contract_phase` + `withOrgContext()` (`SET LOCAL "app.org_id"`) wired in `src/db/client.ts` & `decision.routes.ts`; non-owner RLS verified in `rls-isolation.test.ts` (prod app role must use `NOBYPASSRLS`) |
| B2 Roles VIEWER/OWNER, permission matrix | PARTIAL | `OWNER`/`ADMIN`/`OPERATOR` enforcement active; granular VIEWER/permission-matrix UI PENDING |
| B3 Postgres-backed durable queue (SKIP LOCKED) | DONE | `leaseFromDb()`, `heartbeat()`, `reclaimStaleLeasedJobs()`, `pollDbOnce()`, `startDbWorkerLoop()`, graceful `SIGTERM` drain; verified in `queue-lease-lifecycle.test.ts` |
| B4 SSRF guard on connector URLs | DONE | `validateExternalHttpUrl` in `src/utils/url-guard.ts` wired into `SentryMCPConnector` & `JiraMCPConnector`; verified in `url-guard.test.ts` |
| B4 HMAC-signed agent tasks | DONE | Per-device `hmacKeyHex`, `verifyTaskHmac` before OS exec in `agent/nexagent-agent.mjs`, fail-closed `401` on `/agent/tasks/:id/result`; verified in `agent-remediation.test.ts` |
| B4 Zod on every route guard test | PARTIAL | Zod validation applied across routes; automated route-wide grep guard test PENDING |
| B5 `/metrics` Prometheus exposition | DONE | `src/observability/metrics.ts`; 6 tests |
| B5 `/health/live` + `/health/ready` probes | DONE | In `app.ts`; tested |
| B6 Non-root Dockerfile + HEALTHCHECK | DONE | `backend/Dockerfile` |
| B6 `docker-compose.prod.yml` | PARTIAL | Dev compose exists; prod compose with TLS/prometheus PENDING |
| B7 PII redaction before LLM | DONE (pre-existing) | `guardrails/pre-llm-screen.ts`, `scanner.ts` |
| B7 Per-org retention policy, data export, org delete | PENDING | |
| B8 Circuit breaker / LLM failover | PARTIAL | Retry/backoff + mock/single-provider fallback exist; formal circuit-breaker state machine PENDING |
| B9 Coverage thresholds (85%/80%/94%/85%) | DONE | `vitest.config.ts` (`85.82%` stmts, `80.58%` branches, `95.31%` funcs, `85.82%` lines); `docs/evidence/coverage/` |
| B9 Load test scripts | PENDING-HUMAN | Hardware + compose stack required |
| B10 OpenAPI 3.1 from Zod schemas | DONE | `docs/openapi.json`, `/docs` endpoint |
| B11 Connector setup wizard UI | PENDING | |

## Rubric self-scores (0–10)

| Dimension | Score | Justification |
|---|---|---|
| Multi-tenancy & isolation | **8/10** | Organization/Membership schema, `/orgs` routes, `orgId` filters, Postgres RLS migration + `withOrgContext` `SET LOCAL` helper, and 10+ isolation/RLS tests. |
| Authn/z & audit | **7/10** | bcrypt, JWT httpOnly + stateless SSE JWT, rate-limit, RBAC (`OWNER`/`ADMIN`/`OPERATOR`), audit logs. Full UI permission matrix & refresh rotation PENDING. |
| Reliability/durability | **8/10** | MinHeap + Postgres `SKIP LOCKED` worker loop, periodic heartbeats, stale lease reclaim, DLQ replay, and graceful `SIGTERM` drain. Circuit breaker state machine PENDING. |
| Security hardening | **8.5/10** | Zod validation, HMAC webhooks, T09 signed agent tasks, T12 SSRF guard, guardrail Trie + scanner, non-root Docker, `verify-package`, Gitleaks, `THREAT_MODEL.md`. |
| Observability & ops | **7/10** | `/metrics` Prometheus, `/health/live+ready+detail`, requestId tracking, pino logs, Langfuse OTel spans, `/health` UI. Grafana alerts PENDING. |
| Deployment & config | **6.5/10** | Non-root Dockerfile, healthcheck, CI workflow, startup validation, `.env.demo/live.example`. Prod compose with TLS + k8s manifests PENDING. |
| Data governance | **5.5/10** | Pre-LLM PII redaction, diff-safe guardrail profile, audit log, anonymized replay template. Per-org retention, export, org-delete PENDING. |
| Tests & quality gates | **8.5/10** | 286/286 tests across 49 files, `85.82%/80.58%/95.31%/85.82%` coverage thresholds passing, RLS + queue lease integration suites, demo 12/12 strict, 22/22 `check-wired`. |
| Integrations & agent | **8/10** | Sentry real HTTP, Slack/GitHub/Jira/PagerDuty + SSRF guard, outbound workstation agent (`win32`/`linux`/`darwin`) with HMAC task signatures + allowlist-only exec. |
| Onboarding UX & docs | **7/10** | `COMPLETION_STATUS`, auto-generated `METRICS.md` (with real-data Eval 5 + cached Gemini sample), `THREAT_MODEL`, `PERFORMANCE`, OpenAPI 3.1, rotation runbook, `SECURITY.md`. Connector wizard UI PENDING. |

**Overall: ~7.4/10** — Core engineering gaps from v1.1.0 (T09 agent HMAC, T12 SSRF guard, active Postgres `SKIP LOCKED` lease/heartbeat loop, `withOrgContext` RLS transaction helper, and Eval 5 CCEP math + Gemini verification) are resolved and test-verified; remaining deductions are genuinely environment/product features (prod TLS compose, second human IAA labels, hardware load tests, retention/export UI).

## PENDING-HUMAN

1. **Rotate all credentials** before any public deployment (see `docs/runbooks/rotate-credentials.md`).
2. **Second annotator** — fill `data/annotator2_template.csv`, run `python scripts/inter_annotator_agreement.py --compute`.
3. **TLS cert, domain, and cloud account** (`docker-compose.prod.yml` TLS + non-superuser DB role with `NOBYPASSRLS`) for production deployment.
4. **Historical ticket CSV** for shadow-mode pilot (`scripts/replay_historical.ts` template).
5. **Load test** — run against staging compose stack with real hardware & network telemetry.
