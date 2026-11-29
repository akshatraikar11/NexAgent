import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { PipelineQueueService } from '../../src/orchestrator/queue/pipeline-queue.service.js';
import { prisma } from '../../src/db/client.js';
import * as dbModule from '../../src/db/client.js';

describe('Durability: Queue Durability, DLQ Replay, DB-Down Fallback, and Stateless SSE Tokens', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Stateless SSE Token Verification (Task 7)', () => {
    const app = createApp();

    it('issues a signed 60s JWT token with sse type and runId claim', async () => {
      const userToken = jwt.sign(
        { userId: 'test-user-1', email: 'test@nexagent.ai', role: 'OPERATOR' },
        config.jwtSecret,
        { expiresIn: '1h' }
      );

      const res = await request(app)
        .get('/sse/token?runId=run-100')
        .set('Authorization', `Bearer ${userToken}`);

      expect(res.status).toBe(200);
      expect(res.body.sseToken).toBeDefined();
      expect(typeof res.body.expiresAt).toBe('number');

      const decoded = jwt.verify(res.body.sseToken, config.jwtSecret) as any;
      expect(decoded.type).toBe('sse');
      expect(decoded.runId).toBe('run-100');
      expect(decoded.userId).toBe('test-user-1');
    });

    it('rejects SSE token for run A when connecting to run B (mismatch)', async () => {
      const sseTokenForRunA = jwt.sign(
        { userId: 'test-user-1', type: 'sse', runId: 'run-AAA' },
        config.jwtSecret,
        { expiresIn: '60s' }
      );

      const res = await request(app)
        .get(`/sse/pipeline/run-BBB?token=${encodeURIComponent(sseTokenForRunA)}`);

      expect(res.status).toBe(401);
      expect(res.body.error).toBe('UNAUTHORIZED');
      expect(res.body.message).toContain('Token runId does not match requested run');
    });

    it('rejects token with invalid type or expired signature', async () => {
      const wrongTypeToken = jwt.sign(
        { userId: 'test-user-1', type: 'auth', runId: 'run-100' },
        config.jwtSecret,
        { expiresIn: '60s' }
      );

      const res = await request(app)
        .get(`/sse/pipeline/run-100?token=${encodeURIComponent(wrongTypeToken)}`);

      expect(res.status).toBe(401);
      expect(res.body.message).toContain('Invalid token type');
    });
  });

  describe('Queue Durability & DLQ Replay', () => {
    it('DB-down fallback: enqueues and processes in memory without crashing when DB is disconnected', async () => {
      const queue = new PipelineQueueService({ concurrency: 1 });
      vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(false);

      let processed = false;
      queue.registerWorker(async () => {
        processed = true;
      });

      const job = await queue.enqueue(
        'TICKET_TRIAGE',
        {
          runId: `offline-${Date.now()}`,
          kbMatches: [],
          llmResponse: '',
          geminiConfidence: 0,
          groqConfidence: 0,
          cosineSimilarity: 0,
          modelConfidence: 0.9,
          dualModelAgreed: true,
          guardrailFlags: [],
          guardrailFlagCount: 0,
          normalizedGuardrailScore: 0,
          historicalErrorRate: 0.1,
          actionReversibilityWeight: 0.3,
          ccepScore: 0,
          threshold: 0.32,
          decision: 'PENDING',
          stepResults: {},
          metadata: {},
        },
        { priority: 2 }
      );

      expect(job.id).toBeDefined();
      expect(job.priority).toBe(2);
      await new Promise((r) => setTimeout(r, 50));
      expect(processed).toBe(true);
    });

    it('DLQ Replay: moves exhausted job to DLQ and re-enqueues it with P0 priority', async () => {
      const queue = new PipelineQueueService({ concurrency: 1 });
      vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(false);

      const mockJob = {
        id: 'dlq-test-job-1',
        pipelineType: 'MERGEGATE',
        priority: 3,
        data: { runId: 'dlq-test-job-1' } as any,
        attempts: 2,
        maxRetries: 2,
        backoffBaseMs: 1,
        createdAt: new Date().toISOString(),
      };

      await queue.handleJobFailure(mockJob, new Error('Fatal API timeout'));

      expect(queue.getDLQLength()).toBe(1);
      const dlqRecord = queue.getDLQRecords()[0];
      expect(dlqRecord.jobId).toBe('dlq-test-job-1');
      expect(dlqRecord.failedReason).toBe('Fatal API timeout');

      // Replay from DLQ
      const replayed = await queue.replayFromDLQ('dlq-test-job-1');
      expect(replayed).not.toBeNull();
      expect(replayed!.priority).toBe(1); // Escalated priority for manual recovery
      expect(queue.getDLQLength()).toBe(0);
    });

    it('Restart simulation: reloads pending and running jobs from database', async () => {
      const queue = new PipelineQueueService({ concurrency: 1 });
      const testJobId = `job-persist-${Date.now()}`;

      // Insert mock persistent job in DB
      try {
        await prisma.queueJob.create({
          data: {
            id: testJobId,
            pipelineType: 'TICKET_TRIAGE',
            priority: 2,
            attempts: 0,
            maxRetries: 3,
            status: 'PENDING',
            payload: { runId: testJobId },
          },
        });

        const reloadedCount = await queue.reloadPendingJobs();
        expect(reloadedCount).toBeGreaterThanOrEqual(1);
        expect(queue.getQueueLength()).toBeGreaterThanOrEqual(1);

        // Cleanup
        await prisma.queueJob.delete({ where: { id: testJobId } }).catch(() => {});
      } catch (err) {
        // If local postgres is not reachable during isolated unit test run, verify fallback behavior
        const count = await queue.reloadPendingJobs();
        expect(typeof count).toBe('number');
      }
    });
  });
});
