import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { prisma, isDatabaseConnected, resetDbState } from '../../src/db/client.js';
import { PipelineQueueService } from '../../src/orchestrator/queue/pipeline-queue.service.js';
import { makeTestCtx } from '../helpers/pipeline-context.js';

describe('Postgres Queue Leasing, Heartbeat & Stale Lease Reclaim Lifecycle', () => {
  const createdJobIds: string[] = [];

  beforeEach(async () => {
    resetDbState();
    if (await isDatabaseConnected()) {
      // Clear any leftover orphaned PENDING/RUNNING rows from prior non-cleaning runs
      await prisma.queueJob.deleteMany({ where: { status: { in: ['PENDING', 'RUNNING'] } } });
    }
  });

  afterEach(async () => {
    if (createdJobIds.length > 0 && (await isDatabaseConnected())) {
      await prisma.queueJob.deleteMany({ where: { id: { in: createdJobIds } } });
      createdJobIds.length = 0;
    }
  });

  it('leases highest-priority PENDING jobs via SKIP LOCKED without double execution across workers', async () => {
    if (!(await isDatabaseConnected())) return;

    const p3Id = `lease-p3-${Date.now()}`;
    const p1Id = `lease-p1-${Date.now()}`;
    createdJobIds.push(p3Id, p1Id);

    const ctx3 = makeTestCtx({ runId: `run-${p3Id}`, pipelineType: 'TICKET_TRIAGE', ticketTitle: 'Low Prio' });
    const ctx1 = makeTestCtx({ runId: `run-${p1Id}`, pipelineType: 'INCIDENT_RESPONSE', ticketTitle: 'Critical P1' });

    await prisma.queueJob.createMany({
      data: [
        {
          id: p3Id,
          pipelineType: 'TICKET_TRIAGE',
          priority: 3,
          attempts: 0,
          maxRetries: 3,
          status: 'PENDING',
          payload: JSON.parse(JSON.stringify(ctx3)),
          runAt: new Date(Date.now() - 5000),
        },
        {
          id: p1Id,
          pipelineType: 'INCIDENT_RESPONSE',
          priority: 1,
          attempts: 0,
          maxRetries: 3,
          status: 'PENDING',
          payload: JSON.parse(JSON.stringify(ctx1)),
          runAt: new Date(Date.now() - 1000),
        },
      ],
    });

    const workerA = new PipelineQueueService({ concurrency: 1 });
    const workerB = new PipelineQueueService({ concurrency: 1 });

    // Even when called concurrently, SKIP LOCKED hands distinct rows (and P1 must go to at least one)
    const [leaseA, leaseB] = await Promise.all([workerA.leaseFromDb(), workerB.leaseFromDb()]);
    expect(leaseA).not.toBeNull();
    expect(leaseB).not.toBeNull();
    expect(leaseA!.id).not.toBe(leaseB!.id);
    expect([leaseA!.id, leaseB!.id]).toContain(p1Id);
    expect([leaseA!.id, leaseB!.id]).toContain(p3Id);

    // No extra pending job remains for a third worker
    const leaseC = await workerA.leaseFromDb();
    expect(leaseC).toBeNull();
  });

  it('reclaims stale RUNNING jobs, runs via pollDbOnce, extends lease via heartbeat(), and stops loop cleanly', async () => {
    if (!(await isDatabaseConnected())) return;

    const staleId = `lease-stale-${Date.now()}`;
    createdJobIds.push(staleId);

    const ctx = makeTestCtx({ runId: `run-${staleId}`, pipelineType: 'TICKET_TRIAGE', ticketTitle: 'Recovered Crash Job' });
    await prisma.queueJob.create({
      data: {
        id: staleId,
        pipelineType: 'TICKET_TRIAGE',
        priority: 2,
        attempts: 1,
        maxRetries: 3,
        status: 'RUNNING',
        payload: JSON.parse(JSON.stringify(ctx)),
        runAt: new Date(Date.now() - 120_000),
      },
    });
    // Backdate updatedAt 120s into the past to simulate a crashed worker missing heartbeats
    await prisma.$executeRaw`
      UPDATE queue_jobs SET "updatedAt" = NOW() - interval '120 seconds' WHERE id = ${staleId}
    `;
    const beforeRow = await prisma.queueJob.findUnique({ where: { id: staleId } });
    const staleUpdatedAt = beforeRow!.updatedAt.getTime();

    const q = new PipelineQueueService({ concurrency: 1, heartbeatIntervalMs: 25 });
    let executedJobId = '';
    let midRunUpdatedAt = 0;

    q.registerWorker(async (job) => {
      executedJobId = job.id;
      await new Promise((r) => setTimeout(r, 90));
      const midRow = await prisma.queueJob.findUnique({ where: { id: job.id } });
      midRunUpdatedAt = midRow!.updatedAt.getTime();
    });

    const completedPromise = new Promise<string>((resolve) => {
      q.once('job:completed', (e: { jobId: string }) => resolve(e.jobId));
    });

    // pollDbOnce reclaims stale RUNNING row -> leases via SKIP LOCKED -> executes with heartbeat
    const leasedCount = await q.pollDbOnce(60);
    expect(leasedCount).toBe(1);

    const completedJobId = await completedPromise;
    expect(completedJobId).toBe(staleId);
    expect(executedJobId).toBe(staleId);
    expect(midRunUpdatedAt).toBeGreaterThan(staleUpdatedAt);

    const afterRow = await prisma.queueJob.findUnique({ where: { id: staleId } });
    expect(afterRow?.status).toBe('COMPLETED');
    expect(afterRow?.attempts).toBe(2);

    // Loop start/stop idempotency + clean clear() shutdown
    q.startDbWorkerLoop(500, 60);
    q.startDbWorkerLoop(500, 60); // idempotent guard
    q.stopDbWorkerLoop();
    q.clear();
  });
});
