import express, { Express, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { requestLogger } from './middleware/requestLogger.js';
import { globalErrorHandler } from './middleware/errorHandler.js';
import { authenticateJWT, AuthenticatedRequest } from './middleware/auth.js';
import { authRouter } from './routes/auth.routes.js';
import { ticketRouter } from './routes/ticket.routes.js';
import { decisionRouter } from './routes/decision.routes.js';
import { pipelineRouter } from './routes/pipeline.routes.js';
import { sseRouter } from './routes/sse.routes.js';
import { categoryRouter } from './routes/category.routes.js';
import { settingsRouter } from './routes/settings.routes.js';
import { auditRouter } from './routes/audit.routes.js';
import { kbRouter } from './routes/kb.routes.js';
import { slaRouter } from './routes/sla.routes.js';
import { correlationRouter } from './routes/correlation.routes.js';
import { notificationsRouter } from './routes/notifications.routes.js';
import { analyticsRouter } from './routes/analytics.routes.js';
import { webhookRouter } from './routes/webhook.routes.js';
import { agentRouter } from './routes/agent.routes.js';
import { orgRouter } from './routes/org.routes.js';
import { targetRouter } from './routes/target.routes.js';
import { initLangfuseTracing } from './observability/langfuse.js';
import { metrics, collectRuntimeMetrics } from './observability/metrics.js';
import { config } from './config/index.js';
import { isDatabaseConnected } from './db/client.js';
import { chromaKBClient } from './chromadb/client.js';
import { pipelineQueue } from './orchestrator/queue/pipeline-queue.service.js';
import { getExecutionMode } from './ccep/types.js';
import { bootstrapQueueWorkers } from './orchestrator/queue/bootstrap.js';
import fs from 'fs';
import path from 'path';

const APP_VERSION = (() => {  try {
    const pkgPath = path.resolve(__dirname, '../package.json');
    const raw = fs.readFileSync(pkgPath, 'utf-8');
    const parsed = JSON.parse(raw) as { version?: string };
    return parsed.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
})();

// Initialize observability once per process
initLangfuseTracing();

const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  validate: false,
  message: { error: 'TOO_MANY_REQUESTS', message: 'Webhook rate limit exceeded. Max 60 requests per minute per IP.' },
});

export function createApp(): Express {
  const app = express();
  bootstrapQueueWorkers();

  app.use(helmet());

  app.use(cors({
    origin: process.env.ALLOWED_ORIGIN
      ? process.env.ALLOWED_ORIGIN.split(',').map((o) => o.trim())
      : ['http://localhost:3000', 'http://localhost:3001'],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Fit-Weights-Secret'],
  }));

  app.use(express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      (req as any).rawBody = buf;
    },
  }));
  app.use(requestLogger);

  app.get('/health', async (_req, res) => {
    const [db, kb] = await Promise.all([
      isDatabaseConnected(),
      chromaKBClient.getBackendStatus(),
    ]);
    const mockMode = process.env.MOCK_MODE === 'true';
    const executionMode = getExecutionMode(process.env);
    const qStatus = pipelineQueue.getQueueStatus();

    res.json({
      status: db ? 'UP' : 'DEGRADED',
      system: 'NexAgent Platform',
      version: APP_VERSION,
      db,
      kb,
      mockMode,
      executionMode,
      queueDepth: qStatus.queueLength,
      dlqDepth: qStatus.dlqLength,
      timestamp: new Date().toISOString(),
    });
  });

  /**
   * GET /metrics — Prometheus text exposition.
   * Network-restricted: requires either a valid JWT or METRICS_BEARER_TOKEN when set.
   */
  app.get('/metrics', async (req, res) => {
    const required = process.env.METRICS_BEARER_TOKEN;
    if (required) {
      const provided = req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice(7)
        : undefined;
      if (provided !== required) {
        res.status(401).end();
        return;
      }
    } else {
      // No token configured: fall back to JWT auth (network-restriction guidance in docs)
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) {
        res.status(401).end();
        return;
      }
      try {
        const jwt = (await import('jsonwebtoken')).default;
        jwt.verify(authHeader.slice(7), config.jwtSecret);
      } catch {
        res.status(401).end();
        return;
      }
    }

    await collectRuntimeMetrics(() => pipelineQueue.getQueueStatus(), isDatabaseConnected);
    res.type('text/plain; version=0.0.4').send(metrics.render());
  });

  // Kubernetes-style probes
  app.get('/health/live', (_req, res) => {
    res.status(200).json({ status: 'alive', uptime: process.uptime() });
  });
  app.get('/health/ready', async (_req, res) => {
    const [db, kb] = await Promise.all([isDatabaseConnected(), chromaKBClient.getBackendStatus()]);
    const ready = db; // DB is required; KB fallback is acceptable
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not-ready', db, kb });
  });

  app.get('/health/detail', authenticateJWT, async (_req: AuthenticatedRequest, res: Response) => {    const [dbOk, kb] = await Promise.all([
      isDatabaseConnected(),
      chromaKBClient.getBackendStatus(),
    ]);
    const mockMode = process.env.MOCK_MODE === 'true';
    const executionMode = getExecutionMode(process.env);
    const qStatus = pipelineQueue.getQueueStatus();

    res.json({
      status: dbOk ? 'UP' : 'DEGRADED',
      version: APP_VERSION,
      db: dbOk,
      kb,
      mockMode,
      executionMode,
      queueDepth: qStatus.queueLength,
      dlqDepth: qStatus.dlqLength,
      timestamp: new Date().toISOString(),
      services: {
        database: dbOk ? 'UP' : 'DOWN',
        chromadb: kb === 'chroma' ? 'UP' : 'DOWN',
        llm: mockMode ? 'mock' : 'live',
      },
    });
  });

  app.use('/auth', authRouter);
  app.use('/tickets', ticketRouter);
  app.use('/decisions', decisionRouter);
  app.use('/pipelines', pipelineRouter);
  app.use('/sse', sseRouter);
  app.use('/categories', categoryRouter);
  app.use('/settings', settingsRouter);
  app.use('/audit-logs', auditRouter);
  app.use('/kb', kbRouter);
  app.use('/sla', slaRouter);
  app.use('/correlation', correlationRouter);
  app.use('/notifications', notificationsRouter);
  app.use('/analytics', analyticsRouter);
  app.use('/webhooks', webhookLimiter, webhookRouter);
  app.use('/agent', agentRouter);
  app.use('/orgs', orgRouter);
  app.use('/target', targetRouter);

  // OpenAPI spec — ADMIN-only in production, open in dev/mock mode
  app.get('/docs', authenticateJWT, (req: AuthenticatedRequest, res: Response) => {
    if (config.nodeEnv === 'production' && req.user?.role !== 'ADMIN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'API docs require ADMIN role in production' });
      return;
    }
    const specPath = path.resolve(__dirname, '../../docs/openapi.json');
    if (!fs.existsSync(specPath)) { res.status(404).json({ error: 'NOT_FOUND', message: 'OpenAPI spec not generated yet. Run: cd backend && npx tsx scripts/gen-openapi.ts' }); return; }
    res.type('application/json').send(fs.readFileSync(specPath, 'utf-8'));
  });

  app.use(globalErrorHandler);
  return app;
}

export const app = createApp();
