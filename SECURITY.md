# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| v1.1.x (product/v1.1) | ✅ Active |
| v1.0.0 | Security patches only |
| < 1.0 | ❌ Not supported |

## Reporting a vulnerability

**Do not open a public GitHub issue for security vulnerabilities.**

Email: security@nexagent.local *(replace with your real address before deploy)*

Include:
- Description and affected component
- Steps to reproduce or PoC
- Severity estimate (CVSS if possible)

You will receive an acknowledgement within 2 business days and a resolution timeline within 7 days for critical/high issues.

## Disclosure policy

We follow coordinated disclosure. We will credit researchers in release notes unless you request otherwise.

## Security controls summary

| Area | Control |
|---|---|
| Authentication | bcrypt (cost 10), JWT RS256/HS256, httpOnly cookie, rate-limit + lockout |
| Authorisation | Role matrix (OWNER/ADMIN/OPERATOR/VIEWER), org-scoped JWT, Prisma query filters |
| Secrets | Never in code/logs; env or Docker secrets; `verify-package` blocks commits |
| Webhooks | HMAC-SHA256 (GitHub, Sentry), timing-safe compare, 5-min replay window |
| Input validation | Zod schemas on every route; pre-LLM PII screen; guardrail scanner |
| Outbound SSRF | `validateExternalHttpUrl` blocks localhost, RFC1918, CGNAT, and IMDS endpoints in HTTP connectors |
| Agent tasks | Allowlist-only actions, per-device HMAC-SHA256 verification before OS execution, fail-closed backend |
| Transport | TLS enforced in production; `secure` cookie flag; HSTS via helmet |
| Dependency scanning | `npm audit` + Trivy in CI; Gitleaks pre-commit |
