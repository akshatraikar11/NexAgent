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
export function bootstrapQueueWorkers(): void {
  if (workersRegistered) return;
  workersRegistered = true;

  logger.info('[QUEUE-BOOTSTRAP] Registering pipeline priority queue worker');
  pipelineQueue.registerWorker(async (job) => {
    const steps = getPipelineSteps(job.pipelineType as PipelineType);
    await runPipeline(steps, job.data);
  });
}
