# Completion Status — v1.1 (product/v1.1)

> Self-assessment. Numbers come from commands run in this session; raw outputs are in `docs/evidence/`.
> A real customer pilot is required to validate production readiness.

## Evidence links

| Artifact | Path |
|---|---|
| Vitest JSON (276 tests) | `docs/evidence/vitest-v1.1.json` |
| Coverage summary | `docs/evidence/coverage/coverage-summary.json` |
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
| B1 Prisma RLS (Postgres row-level security) | PARTIAL | orgId filters in Prisma where-clauses implemented; Postgres-level RLS policies PENDING |
| B2 Roles VIEWER/OWNER, permission matrix | PARTIAL | OWNER role in Membership; full VIEWER/permission-matrix in `auth/permissions.ts` PENDING |
| B3 Postgres-backed durable queue (SKIP LOCKED) | PARTIAL | `QueueJob` table exists in schema; in-memory heap still active; SKIP LOCKED worker PENDING |
| B4 SSRF guard on connector URLs | PENDING | Documented in threat model T12 |
| B4 HMAC-signed agent tasks | PENDING | Documented in threat model T09 |
| B4 Zod on every route guard test | PENDING | |
| B5 `/metrics` Prometheus exposition | DONE | `src/observability/metrics.ts`; 6 tests |
| B5 `/health/live` + `/health/ready` probes | DONE | In `app.ts`; tested |
| B6 Non-root Dockerfile + HEALTHCHECK | DONE | `backend/Dockerfile` |
| B6 `docker-compose.prod.yml` | PARTIAL | Dev compose exists; prod compose with TLS/prometheus PENDING |
| B7 PII redaction before LLM | DONE (pre-existing) | `guardrails/pre-llm-screen.ts`, `scanner.ts` |
| B7 Per-org retention policy, data export, org delete | PENDING | |
| B8 Circuit breaker / LLM failover | PARTIAL | MockExecutor fallback exists; circuit-breaker pattern PENDING |
| B9 Coverage thresholds (85%/80%/94%) | DONE | `vitest.config.ts`; `docs/evidence/coverage/` |
| B9 Load test scripts | PENDING-HUMAN | Hardware + compose stack required |
| B10 OpenAPI 3.1 from Zod schemas | DONE | `docs/openapi.json`, `/docs` endpoint |
| B11 Connector setup wizard UI | PENDING | |

## Rubric self-scores (0–10)

| Dimension | Score | Justification |
|---|---|---|
| Multi-tenancy & isolation | **5/10** | Expand-phase schema + orgId filters + 10-test isolation suite. Postgres RLS, contract migration, and per-org Chroma collections PENDING. |
| Authn/z & audit | **6/10** | bcrypt, JWT httpOnly, rate-limit, role check on all routes. OWNER role added. Full permission matrix, invite flow, refresh-token rotation PENDING. |
| Reliability/durability | **5.5/10** | In-memory queue with retry/DLQ works. Postgres SKIP LOCKED durability, circuit breaker, graceful SIGTERM PENDING. |
| Security hardening | **6/10** | Zod on all routes, HMAC webhooks, guardrail scanner, non-root Docker, verify-package, SECURITY.md, threat model. SSRF guard + signed agent tasks PENDING. |
| Observability & ops | **6.5/10** | `/metrics` Prometheus, `/health/live+ready`, request counters, pino structured logging, Langfuse tracing, /health UI. Grafana dashboard + alert rules PENDING. |
| Deployment & config | **6/10** | Non-root Dockerfile, healthcheck, CI pipeline, env validation. Prod compose with TLS + k8s manifests PENDING. |
| Data governance | **5/10** | Pre-LLM PII redaction, audit log. Per-org retention, data export, org-delete PENDING. |
| Tests & quality gates | **8/10** | 276 tests, 85%/80%/94% coverage thresholds enforced, isolation suite, demo 12/12 strict, check-wired. E2E Playwright PENDING. |
| Integrations & agent | **7/10** | Sentry real HTTP, Slack fallback, GitHub/Jira/PagerDuty, remote AgentExecutor, enrollment flow. Signed tasks PENDING. |
| Onboarding UX & docs | **6.5/10** | COMPLETION_STATUS, METRICS.md, THREAT_MODEL, PERFORMANCE.md, OpenAPI spec, rotation runbook, SECURITY.md. Connector wizard UI PENDING. |

**Overall: ~6.2/10** — meaningfully above the v1.0.0 baseline, but short of the 8+ targets primarily because B3 (durable queue), B1 Postgres RLS, and B9 load tests require more time than available.

## PENDING-HUMAN

1. **Rotate all credentials** before any public deployment (see `docs/runbooks/rotate-credentials.md`).
2. **Second annotator** — fill `data/annotator2_template.csv`, run `python scripts/inter_annotator_agreement.py --compute`.
3. **TLS cert, domain, and cloud account** for production deployment.
4. **Historical ticket CSV** for shadow-mode pilot (`scripts/replay_historical.ts` template).
5. **Review `docs/THREAT_MODEL.md`** and confirm controls for T09 (signed agent tasks) and T12 (SSRF).
6. **Load test** — run `scripts/loadtest/` against compose stack with hardware specs stated.
7. **Postgres RLS policies** — write and test per-table `CREATE POLICY` after contract migration.
