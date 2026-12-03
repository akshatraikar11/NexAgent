import { EventEmitter } from 'events';
import { logger } from '../../utils/logger.js';
import { PipelineContext, PipelineType } from '../types.js';
import { MinHeap } from '../../utils/min-heap.js';
import { prisma, isDatabaseConnected } from '../../db/client.js';

export interface QueueJob<T = PipelineContext> {
  id: string;
  pipelineType: PipelineType | string;
  priority: number; // 1 = P0 (highest), 4 = P3 (lowest)
  data: T;
  attempts: number;
  maxRetries: number;
  backoffBaseMs: number;
  createdAt: string;
  processedAt?: string;
  failedReason?: string;
  stackTrace?: string;
}

export interface DLQRecord {
  jobId: string;
  pipelineType: string;
  data: PipelineContext;
  failedReason: string;
  stackTrace?: string;
  totalAttempts: number;
  escalatedToDLQAt: string;
}

export type JobProcessor = (job: QueueJob) => Promise<void>;

/**
 * PipelineQueueService — Enterprise Asynchronous Pipeline Priority Queue with
 * Binary Min-Heap, PostgreSQL Persistence, Dead Letter Queue (DLQ), and Exponential Backoff.
 *
 * Algorithmic Guarantees:
 * 1. Priority Enqueuing: O(log N) insert into MinHeap. P0/P1 alerts (weight 1)
 *    preempt background ticket triaging (weight 4) under burst load.
 * 2. Dequeue: O(log N) extract-min.
 * 3. Exponential Backoff: baseDelay * 2^(attempt-1) + jitter protects upstream APIs.
 * 4. Durability & Recovery: PostgreSQL backed (`QueueJob` table). State recovers on crash/restart.
 * 5. Fail-Safe: All DB operations guarded by `isDatabaseConnected()`; falls back to pure in-memory mode if DB is unreachable.
 */
export class PipelineQueueService extends EventEmitter {
  private heap: MinHeap<QueueJob>;
  private dlq: DLQRecord[] = [];
  private concurrency = 3;
  private activeWorkers = 0;
  private inFlightJobIds = new Set<string>();
  private paused = false;
  private timers = new Set<NodeJS.Timeout>();
  private dbPollTimer: NodeJS.Timeout | null = null;
  private heartbeatIntervalMs = 10_000;
  private markingRunningCount = 0;
  private workerProcessor?: JobProcessor;
  private dbWarningLogged = false;

  constructor(options?: { concurrency?: number; heartbeatIntervalMs?: number }) {
    super();
    if (options?.concurrency) {
      this.concurrency = options.concurrency;
    }
    if (options?.heartbeatIntervalMs && options.heartbeatIntervalMs >= 10) {
      this.heartbeatIntervalMs = options.heartbeatIntervalMs;
    }
    // Min-heap ordering: lowest priority number first (1 before 4).
    // If priorities are equal, earliest createdAt wins (FIFO).
    this.heap = new MinHeap<QueueJob>((a, b) => {
      if (a.priority !== b.priority) {
        return a.priority - b.priority;
      }
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  }

  private async safeDbOperation<T>(op: () => Promise<T>): Promise<T | null> {
    try {
      const connected = await isDatabaseConnected();
      if (!connected) {
        if (!this.dbWarningLogged) {
          this.dbWarningLogged = true;
          logger.warn('[QUEUE] Database unreachable — falling back to pure in-memory queue operation');
        }
        return null;
      }
      return await op();
    } catch (err: any) {
      if (!this.dbWarningLogged) {
        this.dbWarningLogged = true;
        logger.warn({ err: err?.message }, '[QUEUE] Database operation failed — proceeding in memory');
      }
      return null;
    }
  }

  /**
   * Reload PENDING, RUNNING, and DEAD_LETTER jobs from PostgreSQL on startup
   */
  async reloadPendingJobs(): Promise<number> {
    return (
      (await this.safeDbOperation(async () => {
        const [jobs, dlqJobs] = await Promise.all([
          prisma.queueJob.findMany({
            where: {
              status: { in: ['PENDING', 'RUNNING'] },
            },
            orderBy: [{ priority: 'asc' }, { runAt: 'asc' }],
          }),
          prisma.queueJob.findMany({
            where: { status: 'DEAD_LETTER' },
            orderBy: { updatedAt: 'desc' },
          }),
        ]);

        for (const dlqRow of dlqJobs) {
          if (!this.dlq.some((d) => d.jobId === dlqRow.id)) {
            this.dlq.push({
              jobId: dlqRow.id,
              pipelineType: dlqRow.pipelineType,
              data: dlqRow.payload as any,
              failedReason: dlqRow.lastError || 'Unknown',
              totalAttempts: dlqRow.attempts,
              escalatedToDLQAt: dlqRow.updatedAt.toISOString(),
            });
          }
        }

        const now = Date.now();
        let reloaded = 0;
        let readyImmediately = 0;
        for (const record of jobs) {
          const job: QueueJob = {
            id: record.id,
            pipelineType: record.pipelineType,
            priority: record.priority,
            data: record.payload as any,
            attempts: record.attempts,
            maxRetries: record.maxRetries,
            backoffBaseMs: 50,
            createdAt: record.createdAt.toISOString(),
          };
          const delayMs = record.runAt.getTime() - now;
          if (delayMs > 0) {
            const timer = setTimeout(() => {
              this.timers.delete(timer);
              this.heap.push(job);
              this.processNext();
            }, delayMs);
            timer.unref?.();
            this.timers.add(timer);
          } else {
            this.heap.push(job);
            readyImmediately++;
          }
          reloaded++;
        }

        if (reloaded > 0) {
          logger.info({ count: reloaded, readyImmediately }, '[QUEUE] Reloaded persistent jobs from database');
          if (readyImmediately > 0) {
            this.processNext();
          }
        }
        return reloaded;
      })) ?? 0
    );
  }

  /**
   * Lease the next highest-priority PENDING job from Postgres using
   * SELECT ... FOR UPDATE SKIP LOCKED.
   * This is safe across multiple worker processes — no double-execution.
   * Falls back to in-memory heap when DB is unavailable.
   */
  async leaseFromDb(): Promise<QueueJob | null> {
    return this.safeDbOperation(async () => {
      return prisma.$transaction(async (tx) => {
        // Raw query: priority ASC (1=P0 first), then oldest runAt, skip locked rows
        const rows = await tx.$queryRaw<Array<{
          id: string; pipelineType: string; priority: number;
          attempts: number; maxRetries: number; payload: unknown; createdAt: Date;
        }>>`
          SELECT id, "pipelineType", priority, attempts, "maxRetries", payload, "createdAt"
          FROM queue_jobs
          WHERE status = 'PENDING' AND "runAt" <= NOW()
          ORDER BY priority ASC, "runAt" ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        `;

        if (!rows.length) return null;
        const row = rows[0];

        await tx.$executeRaw`
          UPDATE queue_jobs SET status = 'RUNNING', attempts = ${row.attempts + 1}, "updatedAt" = NOW()
          WHERE id = ${row.id}
        `;

        const job: QueueJob = {
          id: row.id,
          pipelineType: row.pipelineType as PipelineType,
          priority: row.priority,
          data: row.payload as PipelineContext,
          attempts: row.attempts + 1,
          maxRetries: row.maxRetries,
          backoffBaseMs: 50,
          createdAt: row.createdAt.toISOString(),
          processedAt: new Date().toISOString(),
        };
        logger.info({ jobId: job.id, priority: job.priority }, '[QUEUE-PG] Leased job via SKIP LOCKED');
        return job;
      });
    }) ?? null;
  }

  /**
   * Heartbeat: extend lease on a running job to prevent expiry takeover.
   * Call every 10s from the worker while the job is running.
   */
  async heartbeat(jobId: string): Promise<void> {
    await this.safeDbOperation(async () => {
      await prisma.$executeRaw`
        UPDATE queue_jobs SET "updatedAt" = NOW() WHERE id = ${jobId} AND status = 'RUNNING'
      `;
    });
  }

  /**
   * Reclaim stale RUNNING jobs whose heartbeat has expired (> 60s without update).
   * Run periodically from the worker process.
   */
  async reclaimStaleLeasedJobs(staleSecs = 60): Promise<number> {
    return (await this.safeDbOperation(async () => {
      const staleRows = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM queue_jobs
        WHERE status = 'RUNNING'
          AND "updatedAt" < NOW() - (${staleSecs} * interval '1 second')
      `;
      const reclaimIds = staleRows
        .map((r) => r.id)
        .filter((id) => !this.inFlightJobIds.has(id));
      if (reclaimIds.length === 0) return 0;

      const updated = await prisma.queueJob.updateMany({
        where: { id: { in: reclaimIds }, status: 'RUNNING' },
        data: { status: 'PENDING', runAt: new Date() },
      });
      if (updated.count > 0) {
        logger.warn({ count: updated.count }, '[QUEUE-PG] Reclaimed stale leased jobs');
      }
      return updated.count;
    })) ?? 0;
  }

  /**
   * Register a worker execution handler for queued jobs
   */
  public registerWorker(processor: JobProcessor): void {
    this.workerProcessor = processor;
  }

  /**
   * Enqueue a new pipeline job with priority routing using O(log N) MinHeap push
   */
  async enqueue(
    pipelineType: string,
    context: PipelineContext,
    options?: { priority?: number; maxRetries?: number; backoffBaseMs?: number }
  ): Promise<QueueJob> {
    const job: QueueJob = {
      id: context.runId || `job-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      pipelineType,
      priority: options?.priority ?? 3, // Default normal priority
      data: context,
      attempts: 0,
      maxRetries: options?.maxRetries ?? 3,
      backoffBaseMs: options?.backoffBaseMs ?? 50,
      createdAt: new Date().toISOString(),
    };

    // Persist to Postgres database if connected
    await this.safeDbOperation(async () => {
      await prisma.queueJob.upsert({
        where: { id: job.id },
        create: {
          id: job.id,
          pipelineType: pipelineType as any,
          priority: job.priority,
          attempts: job.attempts,
          maxRetries: job.maxRetries,
          status: 'PENDING',
          payload: context as any,
          runAt: new Date(job.createdAt),
        },
        update: {
          pipelineType: pipelineType as any,
          priority: job.priority,
          attempts: 0,
          status: 'PENDING',
          payload: context as any,
          runAt: new Date(job.createdAt),
        },
      });
    });

    // O(log N) insertion into binary min-heap
    this.heap.push(job);

    this.emit('job:enqueued', { jobId: job.id, priority: job.priority, queueLength: this.heap.size() });
    logger.info({ jobId: job.id, pipelineType, priority: job.priority }, '[QUEUE] Job enqueued');

    this.processNext();
    return job;
  }

  /** Pause dequeuing new jobs (used for controlled queue ordering / maintenance). */
  pauseProcessing(): void {
    this.paused = true;
  }

  /** Resume dequeuing jobs immediately respecting min-heap priorities. */
  resumeProcessing(): void {
    this.paused = false;
    while (this.activeWorkers < this.concurrency && !this.heap.isEmpty()) {
      void this.processNext();
    }
  }

  /**
   * Process next jobs respecting concurrency limits using O(log N) MinHeap pop
   */
  private async processNext(): Promise<void> {
    if (this.paused || this.activeWorkers >= this.concurrency || this.heap.isEmpty()) {
      return;
    }

    const job = this.heap.pop();
    if (!job) return;

    this.activeWorkers++;
    job.attempts++;
    job.processedAt = new Date().toISOString();
    this.emit('job:started', { jobId: job.id, attempt: job.attempts });

    await this.executeJob(job, { markRunningInDb: true });
  }

  /**
   * Executes a claimed or popped QueueJob with periodic DB lease heartbeats.
   * Shared by both the local MinHeap fast-path and the Postgres SKIP LOCKED worker loop.
   */
  private async executeJob(job: QueueJob, options: { markRunningInDb: boolean }): Promise<void> {
    this.inFlightJobIds.add(job.id);
    if (options.markRunningInDb) {
      this.markingRunningCount++;
      try {
        await this.safeDbOperation(async () => {
          // Use DB NOW() so lease timestamps match heartbeat() and reclaimStaleLeasedJobs() clocks
          await prisma.$executeRaw`
            UPDATE queue_jobs
            SET status = 'RUNNING', attempts = ${job.attempts}, "updatedAt" = NOW()
            WHERE id = ${job.id}
          `;
        });
      } finally {
        this.markingRunningCount--;
      }
    }

    const hbTimer = setInterval(() => {
      void this.heartbeat(job.id).catch(() => {});
    }, this.heartbeatIntervalMs);
    if (typeof hbTimer.unref === 'function') {
      hbTimer.unref();
    }

    try {
      this.emit('job:execute', job);
      if (this.workerProcessor) {
        await this.workerProcessor(job);

        // Mark COMPLETED in database
        await this.safeDbOperation(async () => {
          await prisma.queueJob.update({
            where: { id: job.id },
            data: { status: 'COMPLETED' },
          });
        });

        this.emit('job:completed', { jobId: job.id });
      }
    } catch (err: any) {
      await this.handleJobFailure(job, err instanceof Error ? err : new Error(String(err)));
    } finally {
      clearInterval(hbTimer);
      this.inFlightJobIds.delete(job.id);
      this.activeWorkers--;
      this.processNext();
    }
  }

  /**
   * Single DB lease cycle: reclaims expired RUNNING leases from crashed workers,
   * then claims ready PENDING jobs via Postgres FOR UPDATE SKIP LOCKED when the local heap is clear.
   */
  async pollDbOnce(staleSecs = 60): Promise<number> {
    if (
      this.paused ||
      !this.workerProcessor ||
      this.activeWorkers >= this.concurrency ||
      this.markingRunningCount > 0
    ) {
      return 0;
    }
    if (!(await isDatabaseConnected())) {
      return 0;
    }

    const reclaimed = await this.reclaimStaleLeasedJobs(staleSecs);
    if (reclaimed > 0) {
      logger.warn({ reclaimed, staleSecs }, '[QUEUE] Reclaimed stale RUNNING DB leases');
    }

    let leasedCount = 0;
    while (
      !this.paused &&
      this.heap.isEmpty() &&
      this.markingRunningCount === 0 &&
      this.activeWorkers < this.concurrency
    ) {
      const leased = await this.leaseFromDb();
      if (!leased) break;

      leasedCount++;
      this.activeWorkers++;
      leased.processedAt = new Date().toISOString();
      this.emit('job:started', { jobId: leased.id, attempt: leased.attempts, leased: true });

      void this.executeJob(leased, { markRunningInDb: false });
    }

    return leasedCount;
  }

  /**
   * Starts periodic Postgres SKIP LOCKED lease & stale-lease reclaim polling.
   */
  startDbWorkerLoop(pollMs = 2_000, staleSecs = 60): void {
    if (this.dbPollTimer) return;
    this.dbPollTimer = setInterval(() => {
      void this.pollDbOnce(staleSecs).catch((err) => {
        logger.warn({ err: err?.message }, '[QUEUE] DB worker poll cycle error');
      });
    }, pollMs);
    if (typeof this.dbPollTimer.unref === 'function') {
      this.dbPollTimer.unref();
    }
    logger.info({ pollMs, staleSecs }, '[QUEUE] Started Postgres SKIP LOCKED lease & reclaim loop');
  }

  stopDbWorkerLoop(): void {
    if (this.dbPollTimer) {
      clearInterval(this.dbPollTimer);
      this.dbPollTimer = null;
    }
  }

  /**
   * Handle failure with exponential backoff or route to DLQ
   */
  async handleJobFailure(job: QueueJob, error: Error): Promise<void> {
    job.failedReason = error.message;
    job.stackTrace = error.stack;

    if (job.attempts < job.maxRetries) {
      // Calculate exponential backoff delay with 10% jitter
      const exponentialDelay = job.backoffBaseMs * Math.pow(2, job.attempts - 1);
      const jitter = Math.floor(Math.random() * (exponentialDelay * 0.1));
      const retryDelay = exponentialDelay + jitter;

      logger.warn(
        { jobId: job.id, attempt: job.attempts, maxRetries: job.maxRetries, retryDelay },
        '[QUEUE] Job failed — scheduling retry with exponential backoff'
      );

      // Update PENDING status in DB with latest attempt count and error
      await this.safeDbOperation(async () => {
        await prisma.queueJob.update({
          where: { id: job.id },
          data: {
            status: 'PENDING',
            attempts: job.attempts,
            lastError: job.failedReason,
            runAt: new Date(Date.now() + retryDelay),
          },
        });
      });

      this.emit('job:retry_scheduled', { jobId: job.id, attempt: job.attempts, retryDelay });

      const retryTimer = setTimeout(() => {
        this.timers.delete(retryTimer);
        // Re-insert into min-heap with its original priority
        this.heap.push(job);
        this.processNext();
      }, retryDelay);
      retryTimer.unref?.();
      this.timers.add(retryTimer);
    } else {
      // Exceeded max retries -> Move to Dead Letter Queue (DLQ)
      const dlqRecord: DLQRecord = {
        jobId: job.id,
        pipelineType: job.pipelineType,
        data: job.data,
        failedReason: job.failedReason,
        stackTrace: job.stackTrace,
        totalAttempts: job.attempts,
        escalatedToDLQAt: new Date().toISOString(),
      };

      this.dlq.push(dlqRecord);

      // Mark DEAD_LETTER in database
      await this.safeDbOperation(async () => {
        await prisma.queueJob.update({
          where: { id: job.id },
          data: {
            status: 'DEAD_LETTER',
            attempts: job.attempts,
            lastError: job.failedReason,
          },
        });
      });

      logger.error(
        { jobId: job.id, totalAttempts: job.attempts, reason: job.failedReason },
        '[QUEUE-DLQ] Job exceeded max retries and moved to Dead Letter Queue'
      );

      this.emit('job:dlq', dlqRecord);
    }
  }

  /**
   * Replay a job from the DLQ by re-enqueuing it
   */
  async replayFromDLQ(jobId: string): Promise<QueueJob | null> {
    const idx = this.dlq.findIndex((r) => r.jobId === jobId);
    let record: DLQRecord | undefined;
    if (idx !== -1) {
      [record] = this.dlq.splice(idx, 1);
    } else {
      // Check database DLQ if not in in-memory list
      const dbJob = await this.safeDbOperation(async () => {
        return prisma.queueJob.findUnique({ where: { id: jobId } });
      });
      if (dbJob && dbJob.status === 'DEAD_LETTER') {
        record = {
          jobId: dbJob.id,
          pipelineType: dbJob.pipelineType,
          data: dbJob.payload as any,
          failedReason: dbJob.lastError || 'Unknown',
          totalAttempts: dbJob.attempts,
          escalatedToDLQAt: dbJob.updatedAt.toISOString(),
        };
      }
    }

    if (!record) return null;

    logger.info({ jobId }, '[QUEUE-DLQ] Replaying job from Dead Letter Queue');
    return this.enqueue(record.pipelineType, record.data, { priority: 1 });
  }

  getQueueLength(): number {
    return this.heap.size();
  }

  getDLQLength(): number {
    return this.dlq.length;
  }

  getDLQRecords(): readonly DLQRecord[] {
    return [...this.dlq];
  }

  getQueueStatus() {
    return {
      queueLength: this.heap.size(),
      dlqLength: this.dlq.length,
      activeWorkers: this.activeWorkers,
      concurrency: this.concurrency,
    };
  }

  clear(): void {
    this.stopDbWorkerLoop();
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.paused = false;
    this.heap.clear();
    this.dlq = [];
    this.activeWorkers = 0;
  }
}

export const pipelineQueue = new PipelineQueueService();
