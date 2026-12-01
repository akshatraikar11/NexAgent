> **ARCHIVAL � SUPERSEDED.** This snapshot reflects the state at its capture date and is kept for history only. Current metrics live in docs/METRICS.md (regenerate via cd backend && npm run gen:metrics).

---

# NexAgent Final Hardening Baseline

Recorded: 2026-11-29 on branch `hardening/nexagent` (`git status` clean at commit `82c2b6b`).

## Baseline Checks

| Check | Command | Result |
|---|---|---|
| Backend Typecheck | `cd backend && npx tsc --noEmit` | Pass (exit 0) |
| Backend Test Suite | `cd backend && npx vitest run` | Pass — **32 test files, 176 tests** |
| Backend Demo | `cd backend && npm run demo` | Pass — **11/11 scenarios PASS (100%)** |
| Frontend Typecheck | `cd frontend && npx tsc --noEmit` | Pass (exit 0) |
| Frontend Production Build | `cd frontend && npm run build` | Pass — Next.js 14.2.35 (24/24 routes) |

## Non-Regression Thresholds

- `backend` test count must stay **>= 176** across **>= 32** test files (all passing).
- `backend` and `frontend` `tsc --noEmit` must exit 0.
- `npm run demo` must stay **11/11** (`MOCK_MODE=true` demo behavior unchanged).
- `frontend` `npm run build` must succeed.

