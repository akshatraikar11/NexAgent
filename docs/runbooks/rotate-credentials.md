# Runbook — Credential Rotation

Every secret referenced by `backend/.env.example`. Rotate on schedule (90 days) or immediately on suspected leak.

## General procedure

1. Generate the new value (never reuse the old one).
2. Update the secret in the **provider console first** (so the new value is valid before the app uses it).
3. Update the deployment secret store (env file outside the repo, Docker secret, or cloud secret manager).
4. Restart api and worker: `docker compose -f docker-compose.prod.yml up -d --force-recreate api worker`.
5. Verify: `curl -s http://localhost:3001/health` and check connector pages show "configured".

## Per-secret steps

| Secret | Where to rotate | Command to generate |
|---|---|---|
| `JWT_SECRET` | self-managed | `node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"` — rotating invalidates all sessions; users must log in again |
| `ADMIN_PASSWORD` | self-managed | strong password; re-seed admin |
| `GEMINI_API_KEY` | Google AI Studio → API keys | console-generated |
| `GROQ_API_KEY` | console.groq.com → API Keys | console-generated |
| `JIRA_API_TOKEN` | id.atlassian.com → Security → API tokens | console-generated |
| `SLACK_BOT_TOKEN` | api.slack.com/apps → your app → OAuth & Permissions → Reinstall | `xoxb-...` from reinstall |
| `GITHUB_TOKEN` | github.com → Settings → Developer settings → PATs | console-generated |
| `SENTRY_AUTH_TOKEN` | sentry.io → Settings → Auth Tokens | console-generated |
| `PAGERDUTY_TOKEN` | pagerduty.com → Integrations → API Access | console-generated |
| `GITHUB_WEBHOOK_SECRET` | GitHub repo → Settings → Webhooks → your hook | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` — must match on both sides |
| `SENTRY_WEBHOOK_SECRET` | Sentry → Settings → Integrations → Webhooks | random hex (32+ bytes) |
| `JIRA_WEBHOOK_SECRET` | Jira → app settings → Webhooks | random hex (32+ bytes) |
| `FIT_WEIGHTS_SECRET` | self-managed | random hex (32+ bytes); must match `fit_weights.py` config |
| `APP_ENCRYPTION_KEY` (v1.1+) | self-managed, versioned | see AES-GCM key rotation below |

## AES-256-GCM connector-credential key rotation

Connector credentials (per-org, B1) are encrypted with `APP_ENCRYPTION_KEY`. To rotate:

1. Generate new key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
2. Deploy with BOTH old and new keys (`APP_ENCRYPTION_KEY` = new, `APP_ENCRYPTION_KEY_PREVIOUS` = old). The app decrypts with old, re-encrypts on next write.
3. Trigger a connector settings save per org (re-encrypts).
4. After one full rotation window, remove `APP_ENCRYPTION_KEY_PREVIOUS`.

## If a key leaked

1. **Revoke immediately in the provider console** (do not wait for a new key to exist).
2. Rotate the secret per the table above.
3. For `JWT_SECRET`: all sessions die; announce re-login.
4. For webhook secrets: also verify no unauthorized webhooks were accepted during the exposure window (`GET /audit-logs` and Postgres `processed_webhook_deliveries` for unknown deliveries).
5. For connector tokens: audit provider-side logs for actions taken with the leaked token during the window; report to the provider if abuse is confirmed.
6. File the incident in `docs/audit/` with timeline and scope.
