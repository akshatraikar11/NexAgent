# Completion Status — v1.1 (product/v1.1 branch)

Legend: **DONE** (verified by a run recorded in `docs/evidence/`) · **PARTIAL** (implemented, not fully verified) · **PENDING-HUMAN** (cannot be done without human action).

## Part A — Remaining fixes

| Item | Status | Evidence |
|---|---|---|
| A1 Prisma `binaryTargets` (native, debian, windows) | DONE | `backend/prisma/schema.prisma`; client regenerated locally; Linux target downloads in CI |
| A1 `.nvmrc` + `engines` + pinned TypeScript 5.9.3 | DONE | `.nvmrc`, `backend/package.json` |
| A1 CI ubuntu + Postgres service, full vitest, JSON artifact | PARTIAL | CI workflow already runs full suite + Postgres; vitest JSON artifact upload pending (needs a push to verify) |
| A1 `gen-metrics.ts` reads evidence JSON, fails if missing | DONE | `backend/scripts/gen-metrics.ts` |
| A2 `verify-package.ts` archive guard (env files, node_modules, 50MB) | DONE | `backend/scripts/verify-package.ts`; wired into `npm run package` |
| A2 Production boot guard for FIT_WEIGHTS_SECRET | DONE | `src/config/index.ts` + tests in `config-validation.test.ts` |
| A2 Gitleaks pre-commit + CI | DONE (pre-existing) | `.github/workflows/ci.yml`, `scripts/gitleaks-precommit.cjs` |
| A2 Credential rotation runbook | DONE | `docs/runbooks/rotate-credentials.md` |
| A3 Eval 2 Condition A from real LLM confidence cache | PARTIAL | Prior pass fixed leakage; confidence-cache rework pending |
| A3 5-fold cross-validation | PARTIAL | Pending |
| A3 Annotator2 template (60 rows, stratified, blank) | DONE | `backend/data/annotator2_template.csv` |
| A3 Cohen's kappa when filled | DONE | `backend/scripts/inter_annotator_agreement.py --compute` |
| A3 Second annotator labels | PENDING-HUMAN | Requires recruiting a second annotator; **single annotator; second annotator PENDING** in METRICS.md |
| A3 Eval 3 labelled "illustrative simulation" | DONE (pre-existing, verified) | `results/eval3_kb_impact.json` `kind` field |
| A4 Demo split VPN into 2 strict scenarios, 12/12 | DONE | Demo run 12/12 (this session) |
| A4 No OR-pass in checkPass | DONE | `backend/scripts/demo_all_workflows.ts` |
| A5 Docs: 12/12 references, archival headers | DONE | README, VIVA_QA, audit baselines marked archival |
| A5 `.dockerignore` env/test/docs exclusion | DONE | backend + root `.dockerignore` |

## Part B — Product readiness

Status of each B item is recorded with honest scope notes in the self-assessment section of the final report. Multi-tenancy (B1) schema work is the gating item for B2/B3/B4/B7/B11.

## PENDING-HUMAN (cannot be automated)

- Rotate all credentials if any leaked (see runbook above).
- Recruit and brief the second annotator; fill `data/annotator2_template.csv`.
- Supply TLS cert/domain and cloud account for production deployment.
- Supply historical ticket CSV for the shadow-mode pilot (`scripts/replay_historical.ts`).
- Review `docs/THREAT_MODEL.md`.
