import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { pipelineQueue } from '../../src/orchestrator/queue/pipeline-queue.service.js';
import * as dbModule from '../../src/db/client.js';
import * as registryModule from '../../src/orchestrator/registry.js';
import { makeTestCtx } from '../helpers/pipeline-context.js';
import { FatalError } from '../../src/orchestrator/errors.js';

function sentrySig(raw: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(raw).digest('hex');
}

describe('Phase 1 — DLQ Replay Authorization & Webhook Priority Queue', () => {
  const app = createApp();
  const originalEnv = { ...process.env };

  const adminToken = jwt.sign(
    { userId: 'phase1-admin', email: 'admin@nexagent.test', role: 'ADMIN' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );
  const operatorToken = jwt.sign(
    { userId: 'phase1-op', email: 'op@nexagent.test', role: 'OPERATOR' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );

  beforeEach(() => {
    vi.restoreAllMocks();
    pipelineQueue.clear();
    process.env.MOCK_MODE = 'true';
    process.env.SENTRY_WEBHOOK_SECRET = 'phase1-sentry-secret';
    process.env.JIRA_WEBHOOK_SECRET = 'phase1-jira-secret';
    process.env.GITHUB_WEBHOOK_SECRET = 'phase1-github-secret';
  });

  afterEach(() => {
    pipelineQueue.clear();
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it('POST /pipelines/queue/dlq/:jobId/replay returns 404 for unknown job id', async () => {
    vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(false);

    const res = await request(app)
      .post('/pipelines/queue/dlq/non-existent-job-999/replay')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('NOT_FOUND');
  });

  it('POST /pipelines/queue/dlq/:jobId/replay rejects OPERATOR role with 403', async () => {
    const res = await request(app)
      .post('/pipelines/queue/dlq/any-job-id/replay')
      .set('Authorization', `Bearer ${operatorToken}`);

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('FORBIDDEN');
  });

  it('ADMIN replay of a real DLQ job re-enqueues it at priority 1 and drains DLQ', async () => {
    vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(false);
    pipelineQueue.pauseProcessing();

    const failedJob = await pipelineQueue.enqueue(
      'TICKET_TRIAGE',
      makeTestCtx({ runId: 'dlq-real-job-1' }),
      { priority: 3, maxRetries: 1 }
    );
    failedJob.attempts = 1;
    await pipelineQueue.handleJobFailure(failedJob, new Error('Simulated downstream failure'));
    expect(pipelineQueue.getDLQLength()).toBe(1);

    const res = await request(app)
      .post(`/pipelines/queue/dlq/${failedJob.id}/replay`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.job.id).toBe(failedJob.id);
    expect(res.body.job.priority).toBe(1);
    expect(pipelineQueue.getDLQLength()).toBe(0);
  });

  it('P0 webhook enqueued behind a P3 backlog executes first', async () => {
    vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(false);
    const executionOrder: string[] = [];

    const origSteps = registryModule.getPipelineSteps.bind(registryModule);
    vi.spyOn(registryModule, 'getPipelineSteps').mockImplementation((type) => [
      {
        name: `record_${type}`,
        tool: 'test',
        action: 'track',
        maxRetries: 0,
        execute: async (ctx) => {
          executionOrder.push(`${type}:${ctx.ticketTitle || ctx.runId}`);
          return ctx;
        },
      },
    ]);
    // Avoid unused import warning while referencing original helper type
    expect(typeof origSteps).toBe('function');

    pipelineQueue.pauseProcessing();

    // Enqueue 2 P3 Jira ticket webhooks first (backlog)
    for (const key of ['JIRA-P3-A', 'JIRA-P3-B']) {
      const jiraPayload = JSON.stringify({
        issue: { key, fields: { summary: `Backlog ${key}`, description: 'Low priority backlog' } },
      });
      const r = await request(app)
        .post('/webhooks/jira')
        .set('Content-Type', 'application/json')
        .set('x-jira-webhook-secret', 'phase1-jira-secret')
        .send(jiraPayload);
      expect(r.status).toBe(202);
    }

    // Enqueue a P0 Sentry incident webhook behind the P3 backlog
    const sentryRaw = JSON.stringify({
      id: 'SENTRY-P0-URGENT',
      title: 'Production DB Pool Exhausted',
      culprit: 'db/pool.ts',
    });
    const sentryRes = await request(app)
      .post('/webhooks/sentry')
      .set('Content-Type', 'application/json')
      .set('sentry-hook-signature', sentrySig(sentryRaw, 'phase1-sentry-secret'))
      .send(sentryRaw);
    expect(sentryRes.status).toBe(202);

    // Unpause queue and wait for all 3 jobs to process
    pipelineQueue.resumeProcessing();
    await new Promise<void>((resolve) => {
      const check = () => {
        if (executionOrder.length >= 3) return resolve();
        setTimeout(check, 10);
      };
      check();
    });

    expect(executionOrder[0]).toContain('INCIDENT_RESPONSE:Production DB Pool Exhausted');
    expect(executionOrder.slice(1).every((item) => item.startsWith('TICKET_TRIAGE:'))).toBe(true);
  });

  it('webhook job failing 3x exhausts retries and lands in DLQ', async () => {
    vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(false);
    vi.spyOn(registryModule, 'getPipelineSteps').mockImplementation(() => [
      {
        name: 'always_fail_step',
        tool: 'test',
        action: 'fail',
        maxRetries: 0,
        execute: async () => {
          throw new FatalError('Injected fatal downstream failure', 'always_fail_step');
        },
      },
    ]);

    const dlqPromise = new Promise<any>((resolve) => {
      pipelineQueue.once('job:dlq', (record) => resolve(record));
    });

    const sentryRaw = JSON.stringify({
      id: `SENTRY-DLQ-${Date.now()}`,
      title: 'Failing Alert Job',
      culprit: 'worker.ts',
      metadata: { value: 'Trigger retry loop' },
    });

    const res = await request(app)
      .post('/webhooks/sentry')
      .set('Content-Type', 'application/json')
      .set('sentry-hook-signature', sentrySig(sentryRaw, 'phase1-sentry-secret'))
      .send(sentryRaw);

    expect(res.status).toBe(202);

    const dlqRecord = await dlqPromise;
    expect(dlqRecord.jobId).toBe(res.body.runId);
    expect(dlqRecord.pipelineType).toBe('INCIDENT_RESPONSE');
    expect(dlqRecord.totalAttempts).toBe(3);
    expect(pipelineQueue.getDLQLength()).toBe(1);
  });

  it('grep guard: no setImmediate( calls remain in backend/src/routes', () => {
    const routesDir = path.resolve(process.cwd(), 'src/routes');
    const files = fs.readdirSync(routesDir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = fs.readFileSync(path.join(routesDir, file), 'utf-8');
      expect(content, `Found forbidden setImmediate( in src/routes/${file}`).not.toMatch(/\bsetImmediate\s*\(/);
    }
  });
});
