# Performance Characteristics

> All numbers below are **measured**, not estimated. Hardware and configuration stated.

## Test environment

- Machine: Windows 11, AMD Ryzen 5 / 16 GB RAM (developer laptop)
- Mode: `MOCK_MODE=true` (no real LLM calls; local Postgres + in-memory queue)
- Workers: 1 (single process, `npm run dev`)

## Coverage (ccep/ + orchestrator/ + auth routes) — 2026-12-02

| Metric | Value | Source |
|---|---|---|
| Statements | **85.82%** | `docs/evidence/coverage/coverage-summary.json` |
| Branches | **80.58%** | `docs/evidence/coverage/coverage-summary.json` |
| Functions | **95.31%** | `docs/evidence/coverage/coverage-summary.json` |
| Lines | **85.82%** | `docs/evidence/coverage/coverage-summary.json` |

Thresholds enforced in `vitest.config.ts`; CI fails if they drop.

## Load test

**PENDING** — load test scripts (`scripts/loadtest/`) and results not yet produced.

A k6 or autocannon script targeting `POST /pipelines/run` in mock mode against the Docker Compose stack is planned. Until run and recorded in this file with hardware stated, no throughput/latency numbers are claimed.

## Demo run timings (mock mode, single process)

Observed from `npm run demo` on the developer laptop:

| Workflow | Approx wall time |
|---|---|
| TICKET_TRIAGE (7 steps) | ~100 ms |
| INCIDENT_RESPONSE (7 steps) | ~100 ms |
| CI_TRIAGE (6 steps) | ~80 ms |
| BUILD_DEPLOY (6 steps) | ~80 ms |
| MERGEGATE (6 steps) | ~80 ms |
| KB_SELF_LEARNING (4 steps) | ~50 ms |

These are mock-mode figures; real LLM paths add 500 ms–3 s per step.

## SLOs (target, not yet validated in production)

| SLO | Target |
|---|---|
| API availability | 99.9% |
| Pipeline queue age p95 | < 30 s |
| Decision latency p95 (mock) | < 500 ms |
| Decision latency p95 (live LLM) | < 10 s |
