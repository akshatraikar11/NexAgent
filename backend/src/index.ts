import { z } from 'zod';
import { app } from './app.js';
import { config, validateConfig } from './config/index.js';
import { warnIfDefaultingToShadow } from './config/mode-banner.js';
import { logger } from './utils/logger.js';
import { ensureMCPClients } from './mcp/client-factory.js';
import { flushLangfuse } from './observability/langfuse.js';
import { bootstrapQueueWorkers } from './orchestrator/queue/bootstrap.js';

// ── Startup environment validation ───────────────────────────────────────────
// Refuses to start if critical env vars are missing, insecure, or fail fail-closed rules.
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

// ── MCP clients ───────────────────────────────────────────────────────────────
ensureMCPClients().catch((err) => {
  logger.warn({ err }, 'MCP client initialization skipped');
});

// ── Start server & recover persistent queue jobs ────────────────────────────
bootstrapQueueWorkers({ reloadFromDb: true });

const server = app.listen(config.port, () => {
  logger.info(`NexAgent Backend running on port ${config.port} [${config.nodeEnv}] mockMode=${config.mockMode}`);
});

process.on('SIGTERM', async () => {
  logger.info('SIGTERM signal received. Closing HTTP server...');
  await flushLangfuse();
  server.close(() => {
    logger.info('HTTP server closed.');
    process.exit(0);
  });
});
