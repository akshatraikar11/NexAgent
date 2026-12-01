> **ARCHIVAL � SUPERSEDED.** This snapshot reflects the state at its capture date and is kept for history only. Current metrics live in docs/METRICS.md (regenerate via cd backend && npm run gen:metrics).

---

# NexAgent hardening baseline

Recorded: 2026-11-29 on branch `hardening/nexagent` (Windows, local Postgres available).

Uncommitted work already present on the tree (not part of this baseline commit): DSA/queue/frontend sandbox edits on `main` working copy. Those files were left untouched for Task 0.

## Commands

| Command | Result |
|---|---|
| `cd backend && npx tsc --noEmit` | Pass (exit 0) |
| `cd backend && npx vitest run` | Pass — **28 files, 132 tests**, duration ~22s |
| `cd backend && npm run demo` | Pass — **11/11 scenarios** |
| `cd frontend && npm run build` | Pass — Next.js 14.2.35 production build |

## Vitest notes (Postgres / Prisma)

All 132 tests passed on this machine because `DATABASE_URL` points at a running Postgres instance and the Prisma client is generated.

These files talk to Prisma and **will fail or skip incorrectly without Postgres / a generated Prisma engine**. Do not treat their absence in CI as a regression against this baseline until Task 5 wires Postgres + `prisma migrate deploy` into CI:

- `backend/tests/db/migration.test.ts`
- `backend/tests/integration/http-pipelines.test.ts`
- `backend/tests/integration/pipeline-*.test.ts` (triage, incident, ci-triage, build-deploy, mergegate, kb)
- `backend/tests/integration/sse.test.ts`
- `backend/tests/integration/verification-failure-outcome.test.ts`
- `backend/tests/integration/mcp-fallback.test.ts`

Observed during the green run (not failures): Prisma `P2003` / `P2025` logs when tests use synthetic `runId`s that are not rows in `PipelineRun`. Orchestrator catches those and continues.

CI today (`npx vitest run tests/unit/` only) already omits the integration/db files above.

## Demo

`npm run demo` reported `Workflow demo: 11/11 scenarios PASS (100%)`.

