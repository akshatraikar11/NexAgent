import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';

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
    process.env.MOCK_MODE = 'false';
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    process.env.GITHUB_WEBHOOK_SECRET = originalEnv.GITHUB_WEBHOOK_SECRET;
    process.env.SENTRY_WEBHOOK_SECRET = originalEnv.SENTRY_WEBHOOK_SECRET;
    process.env.JIRA_WEBHOOK_SECRET = originalEnv.JIRA_WEBHOOK_SECRET;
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
});
