import { z } from 'zod';
import { app } from './app.js';
import { config, validateConfig } from './config/index.js';
import { warnIfDefaultingToShadow } from './config/mode-banner.js';
import { logger } from './utils/logger.js';
import { ensureMCPClients } from './mcp/client-factory.js';
import { flushLangfuse } from './observability/langfuse.js';
import { bootstrapQueueWorkers } from './orchestrator/queue/bootstrap.js';
import { pipelineQueue } from './orchestrator/queue/pipeline-queue.service.js';

// ── Startup environment validation ───────────────────────────────────────────
try {
  validateConfig(process.env);
} catch (err: any) {
  logger.error(`[STARTUP] FATAL: ${err.message}`);
  process.exit(1);
}

const EnvSchema = z.object({
  PORT: z.string().optional(),
  NODE_ENV: z.enum(['development', 'production', 'test']).optional(),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  CCEP_THRESHOLD: z.string().optional(),
}).passthrough();

const envResult = EnvSchema.safeParse(process.env);
if (!envResult.success) {
  logger.error({ errors: envResult.error.format() }, '[STARTUP] FATAL: Missing or invalid environment variables');
  process.exit(1);
}

logger.info(`[STARTUP] Environment validated. NODE_ENV=${config.nodeEnv}, mockMode=${config.mockMode}, port=${config.port}`);
warnIfDefaultingToShadow(process.env, logger);

ensureMCPClients().catch((err) => {
  logger.warn({ err }, 'MCP client initialization skipped');
});

bootstrapQueueWorkers({ reloadFromDb: true });

const server = app.listen(config.port, () => {
  logger.info(`NexAgent Backend running on port ${config.port} [${config.nodeEnv}] mockMode=${config.mockMode}`);
});

// ── Graceful shutdown: stop leasing, finish in-flight jobs, then exit ────────
async function shutdown(signal: string) {
  logger.info(`[SHUTDOWN] ${signal} received — stopping queue and closing server`);
  pipelineQueue.stopDbWorkerLoop();
  pipelineQueue.pauseProcessing();

  // Wait up to 30s for active workers to finish
  const deadline = Date.now() + 30_000;
  while (pipelineQueue.getQueueStatus().activeWorkers > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
  }
  if (pipelineQueue.getQueueStatus().activeWorkers > 0) {
    logger.warn('[SHUTDOWN] Timed out waiting for workers; exiting anyway');
  }

  await flushLangfuse();
  server.close(() => {
    logger.info('[SHUTDOWN] HTTP server closed');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5_000); // hard exit if close stalls
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT',  () => void shutdown('SIGINT'));
