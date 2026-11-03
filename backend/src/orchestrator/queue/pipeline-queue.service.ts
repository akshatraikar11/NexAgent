import { EventEmitter } from 'events';
import { logger } from '../../utils/logger.js';
import { PipelineContext } from '../types.js';

export interface QueueJob<T = PipelineContext> {
  id: string;
  pipelineType: string;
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

/**
 * PipelineQueueService — Enterprise Asynchronous Pipeline Queue with
 * Dead Letter Queue (DLQ) and Exponential Backoff.
 *
 * Pattern:
 * 1. Priority Enqueuing: P0 incidents preempt standard tickets.
 * 2. Exponential Backoff: baseDelay * 2^(attempt-1) + jitter.
 * 3. Dead Letter Queue (DLQ): jobs exceeding maxRetries are moved to DLQ
 *    for operator audit and manual replay without data loss.
 */
export class PipelineQueueService extends EventEmitter {
  private queue: QueueJob[] = [];
  private dlq: DLQRecord[] = [];
  private isProcessing = false;
  private concurrency = 3;
  private activeWorkers = 0;

  constructor(options?: { concurrency?: number }) {
    super();
    if (options?.concurrency) {
      this.concurrency = options.concurrency;
    }
  }

  /**
   * Enqueue a new pipeline job with priority routing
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

    // Sorted insert: lowest priority number = highest priority in execution
    const insertIdx = this.queue.findIndex((j) => j.priority > job.priority);
    if (insertIdx === -1) {
      this.queue.push(job);
    } else {
      this.queue.splice(insertIdx, 0, job);
    }

    this.emit('job:enqueued', { jobId: job.id, priority: job.priority, queueLength: this.queue.length });
    logger.info({ jobId: job.id, pipelineType, priority: job.priority }, '[QUEUE] Job enqueued');

    this.processNext();
    return job;
  }

  /**
   * Process next jobs respecting concurrency limits
   */
  private async processNext(): Promise<void> {
    if (this.activeWorkers >= this.concurrency || this.queue.length === 0) {
      return;
    }

    const job = this.queue.shift();
    if (!job) return;

    this.activeWorkers++;
    job.attempts++;
    job.processedAt = new Date().toISOString();
    this.emit('job:started', { jobId: job.id, attempt: job.attempts });

    try {
      this.emit('job:execute', job);
    } catch (err: any) {
      await this.handleJobFailure(job, err);
    } finally {
      this.activeWorkers--;
      this.processNext();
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

      this.emit('job:retry_scheduled', { jobId: job.id, attempt: job.attempts, retryDelay });

      setTimeout(() => {
        // Re-insert with its original priority
        this.queue.unshift(job);
        this.processNext();
      }, retryDelay);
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
  replayFromDLQ(jobId: string): QueueJob | null {
    const idx = this.dlq.findIndex((r) => r.jobId === jobId);
    if (idx === -1) return null;

    const [record] = this.dlq.splice(idx, 1);
    logger.info({ jobId }, '[QUEUE-DLQ] Replaying job from Dead Letter Queue');
    return this.enqueue(record.pipelineType, record.data, { priority: 1 });
  }

  getQueueLength(): number {
    return this.queue.length;
  }

  getDLQLength(): number {
    return this.dlq.length;
  }

  getDLQRecords(): readonly DLQRecord[] {
    return [...this.dlq];
  }

  clear(): void {
    this.queue = [];
    this.dlq = [];
    this.activeWorkers = 0;
  }
}

export const pipelineQueue = new PipelineQueueService();
