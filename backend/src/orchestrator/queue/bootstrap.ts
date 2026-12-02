import { pipelineQueue } from './pipeline-queue.service.js';
import { getPipelineSteps } from '../registry.js';
import { runPipeline } from '../runner.js';
import { PipelineType } from '../types.js';
import { logger } from '../../utils/logger.js';

let workersRegistered = false;

/**
 * Registers workers for the in-memory priority queue scheduler.
 * Safe to call multiple times (idempotent).
 */
export function bootstrapQueueWorkers(options?: { reloadFromDb?: boolean }): void {
  if (!workersRegistered) {
    workersRegistered = true;

    logger.info('[QUEUE-BOOTSTRAP] Registering pipeline priority queue worker');
    pipelineQueue.registerWorker(async (job) => {
      const steps = getPipelineSteps(job.pipelineType as PipelineType);
      const metaBackoff = job.data.metadata?.backoffBaseMs;
      const backoffBaseMs =
        typeof metaBackoff === 'number' && Number.isFinite(metaBackoff)
          ? metaBackoff
          : undefined;
      await runPipeline(steps, job.data, {
        rethrowOnFailure: true,
        ...(backoffBaseMs !== undefined ? { backoffBaseMs } : {}),
      });
    });
  }

  if (options?.reloadFromDb) {
    // Reload persistent pending, running, and dead-letter jobs from DB on server startup
    pipelineQueue.reloadPendingJobs().catch((err) => {
      logger.warn({ err: err?.message }, '[QUEUE-BOOTSTRAP] Could not reload pending jobs on startup');
    });
    // Actively poll Postgres SKIP LOCKED leases & reclaim stale leases from crashed workers
    pipelineQueue.startDbWorkerLoop();
  }
}
