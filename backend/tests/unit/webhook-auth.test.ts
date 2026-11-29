import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { logger } from '../../src/utils/logger.js';
import { redactUrlQuerySecrets } from '../../src/middleware/requestLogger.js';
import { globalErrorHandler } from '../../src/middleware/errorHandler.js';

function githubSig(raw: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
}

function sentrySig(raw: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(raw).digest('hex');
}

describe('Webhook authentication', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.GITHUB_WEBHOOK_SECRET = 'github-test-secret';
    process.env.SENTRY_WEBHOOK_SECRET = 'sentry-test-secret';
    process.env.JIRA_WEBHOOK_SECRET = 'jira-test-secret';
    delete process.env.JIRA_WEBHOOK_ALLOW_QUERY_SECRET;
    process.env.MOCK_MODE = 'false';
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env.GITHUB_WEBHOOK_SECRET = originalEnv.GITHUB_WEBHOOK_SECRET;
    process.env.SENTRY_WEBHOOK_SECRET = originalEnv.SENTRY_WEBHOOK_SECRET;
    process.env.JIRA_WEBHOOK_SECRET = originalEnv.JIRA_WEBHOOK_SECRET;
    if (originalEnv.JIRA_WEBHOOK_ALLOW_QUERY_SECRET === undefined) {
      delete process.env.JIRA_WEBHOOK_ALLOW_QUERY_SECRET;
    } else {
      process.env.JIRA_WEBHOOK_ALLOW_QUERY_SECRET = originalEnv.JIRA_WEBHOOK_ALLOW_QUERY_SECRET;
    }
    process.env.MOCK_MODE = originalEnv.MOCK_MODE;
    process.env.NODE_ENV = originalEnv.NODE_ENV;
  });

  it('valid GitHub signature passes', async () => {
    const app = createApp();
    const raw = JSON.stringify({ zen: 'ok', hook_id: 1 });
    const res = await request(app)
      .post('/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'ping')
      .set('X-Hub-Signature-256', githubSig(raw, 'github-test-secret'))
      .send(raw);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('wrong GitHub signature returns 401', async () => {
    const app = createApp();
    const raw = JSON.stringify({ zen: 'ok' });
    const res = await request(app)
      .post('/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'ping')
      .set('X-Hub-Signature-256', githubSig(raw, 'wrong-secret'))
      .send(raw);

    expect(res.status).toBe(401);
  });

  it('missing GitHub signature header returns 401', async () => {
    const app = createApp();
    const raw = JSON.stringify({ zen: 'ok' });
    const res = await request(app)
      .post('/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'ping')
      .send(raw);

    expect(res.status).toBe(401);
  });

  it('unset GitHub secret returns 503 when not in mock mode', async () => {
    delete process.env.GITHUB_WEBHOOK_SECRET;
    process.env.MOCK_MODE = 'false';
    const app = createApp();
    const raw = JSON.stringify({ zen: 'ok' });
    const res = await request(app)
      .post('/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'ping')
      .send(raw);

    expect(res.status).toBe(503);
    expect(String(res.body.message).toLowerCase()).toContain('webhook not configured');
  });

  it('tampered body returns 401', async () => {
    const app = createApp();
    const original = JSON.stringify({ zen: 'ok' });
    const tampered = JSON.stringify({ zen: 'evil' });
    const res = await request(app)
      .post('/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'ping')
      .set('X-Hub-Signature-256', githubSig(original, 'github-test-secret'))
      .send(tampered);

    expect(res.status).toBe(401);
  });

  it('valid Sentry signature passes ignored-safe payload path', async () => {
    const app = createApp();
    const raw = JSON.stringify({ id: 'ping-only', title: 'sig-check', culprit: 'n/a' });
    const res = await request(app)
      .post('/webhooks/sentry')
      .set('Content-Type', 'application/json')
      .set('sentry-hook-signature', sentrySig(raw, 'sentry-test-secret'))
      .send(raw);

    expect([200, 202]).toContain(res.status);
  });

  it('valid Jira shared secret on ignored payload passes', async () => {
    const app = createApp();
    const raw = JSON.stringify({ webhookEvent: 'jira:issue_updated' });
    const res = await request(app)
      .post('/webhooks/jira')
      .set('Content-Type', 'application/json')
      .set('x-jira-webhook-secret', 'jira-test-secret')
      .send(raw);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ignored');
  });

  it('simulate without JWT returns 401', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/webhooks/simulate')
      .send({ provider: 'github', event: 'ping', payload: {} });

    expect(res.status).toBe(401);
  });

  it('simulate as OPERATOR returns 403', async () => {
    const app = createApp();
    const token = jwt.sign(
      { userId: 'op-1', email: 'op@test.local', role: 'OPERATOR' },
      config.jwtSecret,
      { expiresIn: '1h' }
    );
    const res = await request(app)
      .post('/webhooks/simulate')
      .set('Authorization', `Bearer ${token}`)
      .send({ provider: 'github', event: 'ping', payload: {} });

    expect(res.status).toBe(403);
  });

  it('simulate returns 404 in production', async () => {
    process.env.NODE_ENV = 'production';
    const app = createApp();
    const token = jwt.sign(
      { userId: 'admin-1', email: 'admin@test.local', role: 'ADMIN' },
      config.jwtSecret,
      { expiresIn: '1h' }
    );
    const res = await request(app)
      .post('/webhooks/simulate')
      .set('Authorization', `Bearer ${token}`)
      .send({ provider: 'github', event: 'ping', payload: {} });

    expect(res.status).toBe(404);
  });

  it('rejects Jira ?secret= query param by default', async () => {
    const app = createApp();
    const raw = JSON.stringify({ webhookEvent: 'jira:issue_updated' });
    const res = await request(app)
      .post('/webhooks/jira?secret=jira-test-secret')
      .set('Content-Type', 'application/json')
      .send(raw);

    expect(res.status).toBe(401);
  });

  it('accepts Jira ?secret= query param only when JIRA_WEBHOOK_ALLOW_QUERY_SECRET=true in non-production', async () => {
    process.env.JIRA_WEBHOOK_ALLOW_QUERY_SECRET = 'true';
    process.env.NODE_ENV = 'development';
    const app = createApp();
    const raw = JSON.stringify({ webhookEvent: 'jira:issue_updated' });
    const res = await request(app)
      .post('/webhooks/jira?secret=jira-test-secret')
      .set('Content-Type', 'application/json')
      .send(raw);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ignored');
  });

  it('never accepts Jira ?secret= query param in production even if flag is true', async () => {
    process.env.JIRA_WEBHOOK_ALLOW_QUERY_SECRET = 'true';
    process.env.NODE_ENV = 'production';
    const app = createApp();
    const raw = JSON.stringify({ webhookEvent: 'jira:issue_updated' });
    const queryRes = await request(app)
      .post('/webhooks/jira?secret=jira-test-secret')
      .set('Content-Type', 'application/json')
      .send(raw);
    expect(queryRes.status).toBe(401);

    const headerRes = await request(app)
      .post('/webhooks/jira')
      .set('Content-Type', 'application/json')
      .set('x-jira-webhook-secret', 'jira-test-secret')
      .send(raw);
    expect(headerRes.status).toBe(200);
  });

  it('redacts secret and token query parameters in requestLogger and errorHandler logs', async () => {
    expect(redactUrlQuerySecrets('/webhooks/jira?secret=super_secret_val&foo=1')).toBe(
      '/webhooks/jira?secret=[REDACTED]&foo=1'
    );
    expect(redactUrlQuerySecrets('/sse/pipeline/run-1?token=secret.jwt.value')).toBe(
      '/sse/pipeline/run-1?token=[REDACTED]'
    );

    const infoSpy = vi.spyOn(logger, 'info');
    const app = createApp();
    const raw = JSON.stringify({ webhookEvent: 'jira:issue_updated' });

    await request(app)
      .post('/webhooks/jira?secret=leak_check_secret_value')
      .set('Content-Type', 'application/json')
      .send(raw);

    await request(app).get('/sse/pipeline/run-1?token=leak_check_token_value');

    const loggedLines = infoSpy.mock.calls.map((c) => JSON.stringify(c)).join('\n');
    expect(loggedLines).toContain('secret=[REDACTED]');
    expect(loggedLines).toContain('token=[REDACTED]');
    expect(loggedLines).not.toContain('leak_check_secret_value');
    expect(loggedLines).not.toContain('leak_check_token_value');

    const errorSpy = vi.spyOn(logger, 'error');
    const fakeRes = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    } as any;
    globalErrorHandler(
      new Error('boom'),
      { url: '/webhooks/jira?secret=err_secret_value', originalUrl: '/webhooks/jira?secret=err_secret_value', method: 'POST' } as any,
      fakeRes,
      vi.fn()
    );
    const errLogged = JSON.stringify(errorSpy.mock.calls);
    expect(errLogged).toContain('secret=[REDACTED]');
    expect(errLogged).not.toContain('err_secret_value');
  });
});
