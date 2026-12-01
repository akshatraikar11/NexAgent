# Threat Model — NexAgent v1.1

Method: STRIDE. Scope: backend API, webhook dispatcher, pipeline engine, agent executor, KB, LLM path.

## System boundary

External actors → (HTTPS) → Express API → Prisma/Postgres, ChromaDB, LLM providers, Connectors (Jira/Slack/GitHub/Sentry/PagerDuty), Remote Agent.

## STRIDE table

| ID | Component | Threat | STRIDE | Likelihood | Impact | Control | Test |
|---|---|---|---|---|---|---|---|
| T01 | Auth | Brute-force login | S | High | High | loginLimiter (10/15min), bcrypt cost 10 | `auth-and-security.test.ts` |
| T02 | JWT | Token theft via XSS | S | Medium | High | httpOnly cookie; in-memory token only | `frontend-honesty` test |
| T03 | Webhooks | Forged webhook delivery | S | Medium | High | HMAC-SHA256 + timing-safe compare | `webhook-auth.test.ts` |
| T04 | Webhooks | Replay attack | S | Low | Medium | Idempotency key + 5-min window | `dlq-webhook-queue.test.ts` |
| T05 | Routes | IDOR across tenants | T | Medium | High | orgId JWT claim + Prisma where filter | `org-isolation.test.ts` |
| T06 | LLM input | Prompt injection | T | High | Medium | TrieMatcher + regex scanner, pre-screen | `guardrails.test.ts` |
| T07 | LLM input | PII exfiltration to LLM | I | Medium | High | Pre-LLM redaction | `guardrails.test.ts` |
| T08 | Agent tasks | Arbitrary command exec | E | Low | Critical | Hard-coded allowlist; execFile no shell | `host-remediation-failures.test.ts` |
| T09 | Agent tasks | Task replay / MITM | T | Low | High | HMAC-signed task (B4 pending full impl) | partial |
| T10 | Secrets | Secret committed to git | I | Low | Critical | Gitleaks pre-commit; verify-package | CI |
| T11 | Queue | DLQ replay by non-admin | E | Low | Medium | requireRole('ADMIN') | `dlq-webhook-queue.test.ts` |
| T12 | SSRF | Connector URL hijack | S | Low | High | URL allowlist (B4 SSRF guard pending) | pending |
| T13 | DoS | Pipeline rate exhaustion | D | Medium | Medium | pipelineLimiter (30/10min per user) | `pipeline-queue.test.ts` |
| T14 | Logs | Secret leakage in logs | I | Low | High | Pino transport; no secret fields logged | config test |
| T15 | Multi-tenant | Org A reads Org B data | T | Medium | Critical | orgId filter, isolation suite | `org-isolation.test.ts` |

## Residual risks (PENDING-HUMAN)

- T09: Full HMAC-signed agent task implementation requires per-device key issuance — documented, not yet wired.
- T12: SSRF guard on connector URLs not yet implemented.
- Rotate all credentials before any public deployment (see `docs/runbooks/rotate-credentials.md`).
