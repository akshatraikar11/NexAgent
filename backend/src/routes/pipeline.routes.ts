import { Router, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { prisma } from '../db/client.js';
import { RunPipelineInputSchema } from '../schemas/pipeline.schema.js';
import { getPipelineSteps } from '../orchestrator/registry.js';
import { buildInitialContext } from '../orchestrator/build-context.js';
import { PipelineType } from '../orchestrator/types.js';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { config } from '../config/index.js';
import { getActivePolicy } from '../ccep/policy.js';
import { getExecutionMode } from '../ccep/types.js';
import { pipelineQueue } from '../orchestrator/queue/pipeline-queue.service.js';
import { getPipelinePriority } from '../orchestrator/queue/priorities.js';
import { bootstrapQueueWorkers } from '../orchestrator/queue/bootstrap.js';
import { MOCK_JIRA_ISSUES } from '../mcp/mock-data/jira.mock.js';
import { MOCK_SENTRY_ALERTS } from '../mcp/mock-data/sentry.mock.js';
import { MOCK_CI_RUNS, MOCK_BUILDS, MOCK_PRS, MOCK_PR_DIFFS } from '../mcp/mock-data/github.mock.js';
import { getLiveFeed, type LiveFeedPipelineType } from '../services/live-feed.service.js';

export const pipelineRouter = Router();

// Ensure asynchronous worker processor is registered on the enterprise Priority Queue
bootstrapQueueWorkers();

// Fix #12 Medium — rate limit pipeline execution to prevent LLM cost exhaustion
// Each user limited to 30 pipeline runs per 10 minutes
const pipelineLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => (req as AuthenticatedRequest).user?.userId ?? req.ip ?? 'unknown',
  validate: false,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'TOO_MANY_REQUESTS', message: 'Pipeline rate limit exceeded. Max 30 runs per 10 minutes.' },
});

/**
 * POST /pipelines/run
 *
 * ASYNC pattern (SSE-safe):
 *   1. Create PipelineRun record immediately → return { runId, status: "RUNNING" }
 *   2. Fire pipeline execution in background (no await on response)
 *   3. Client connects SSE to /sse/pipeline/:runId BEFORE steps execute
 *   4. Polling: GET /pipelines/:runId for final result
 *
 * This is the correct fix for the SSE timing bug — the frontend can now
 * subscribe to live step events because the HTTP response is sent before
 * any pipeline step begins.
 */
pipelineRouter.post('/run', authenticateJWT, pipelineLimiter, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = RunPipelineInputSchema.parse(req.body);
    const steps = getPipelineSteps(input.pipelineType);

    // 1. Create PipelineRun immediately (org-scoped when caller has an org context)
    const pipelineRun = await prisma.pipelineRun.create({
      data: {
        type: input.pipelineType,
        status: 'PENDING',
        ...(req.user?.orgId ? { orgId: req.user.orgId } : {}),
        context: {
          ...JSON.parse(JSON.stringify(input)),
          userId: req.user!.userId,
        },
      },
    });

    const initialContext = buildInitialContext(input.pipelineType, {
      runId: pipelineRun.id,
      ticketId: input.ticketId,
      externalTicketId: input.externalTicketId,
      alertId: input.alertId,
      ticketTitle: input.ticketTitle,
      ticketDescription: input.ticketDescription,
      llmResponse: input.llmResponse,
      categoryId: input.categoryId,
      actionType: input.actionType,
      threshold: input.threshold,
      orgId: req.user?.orgId,
      metadata: input.metadata || {},
    });

    // 2. Enqueue pipeline job — carry requestId for log correlation
    const jobPriority = getPipelinePriority(input.pipelineType);
    if (req.requestId) initialContext.metadata.requestId = req.requestId;

    await pipelineQueue.enqueue(input.pipelineType, initialContext, {
      priority: jobPriority,
      maxRetries: 3,
    });

    // 3. Return runId immediately so client can connect SSE before steps start
    res.status(202).json({
      runId: pipelineRun.id,
      status: 'RUNNING',
      pipelineType: input.pipelineType,
      decision: 'PENDING',
      ccepScore: 0,
      message: `Pipeline ${input.pipelineType} started. Connect SSE at /sse/pipeline/${pipelineRun.id}`,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /pipelines/scenarios/:type
 * Returns canonical scenario fixtures (errors, failing tests, PR diffs, alerts, tickets)
 * so workflow pages can preview the actual issue payload before clicking Run.
 */
pipelineRouter.get('/scenarios/:type', authenticateJWT, (req: AuthenticatedRequest, res: Response) => {
  const type = String(req.params.type || '').toUpperCase();
  switch (type) {
    case 'TICKET_TRIAGE':
      res.json({ pipelineType: type, scenarios: Object.values(MOCK_JIRA_ISSUES) });
      return;
    case 'INCIDENT_RESPONSE':
      res.json({ pipelineType: type, scenarios: Object.values(MOCK_SENTRY_ALERTS) });
      return;
    case 'CI_TRIAGE':
      res.json({ pipelineType: type, scenarios: Object.values(MOCK_CI_RUNS) });
      return;
    case 'BUILD_DEPLOY':
      res.json({ pipelineType: type, scenarios: Object.values(MOCK_BUILDS) });
      return;
    case 'MERGEGATE':
      res.json({
        pipelineType: type,
        scenarios: Object.values(MOCK_PRS).map((pr) => ({
          ...pr,
          diffPreview: MOCK_PR_DIFFS[`PR-${pr.prNumber}`] ?? MOCK_PR_DIFFS[`PR-FF-${pr.prNumber}`] ?? '',
        })),
      });
      return;
    default:
      res.status(400).json({ error: 'VALIDATION_ERROR', message: `Unsupported scenario pipelineType: ${type}` });
  }
});

/**
 * GET /pipelines/live-feed/:type?repo=expressjs/express
 * Fetches real live operational items (Bugzilla, GitHub Status, Cloudflare Status,
 * GitHub Actions failing runs, GitHub open PRs + diffs) with safe cached fallback.
 */
pipelineRouter.get('/live-feed/:type', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const type = String(req.params.type || '').toUpperCase();
    const supported = new Set<LiveFeedPipelineType>([
      'TICKET_TRIAGE',
      'INCIDENT_RESPONSE',
      'CI_TRIAGE',
      'BUILD_DEPLOY',
      'MERGEGATE',
    ]);
    if (!supported.has(type as LiveFeedPipelineType)) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: `Unsupported live-feed pipelineType: ${type}` });
      return;
    }

    const repo = typeof req.query.repo === 'string' ? req.query.repo : undefined;
    const feed = await getLiveFeed(type as LiveFeedPipelineType, repo);
    res.json(feed);
  } catch (error) {
    if (error instanceof Error && error.message.includes('Invalid GitHub repository')) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: error.message });
      return;
    }
    next(error);
  }
});

/**
 * GET /pipelines
 * List recent pipeline runs (filterable by ?type=..., org-isolated & IDOR-safe).
 */
pipelineRouter.get('/', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit ?? '20'), 10) || 20));
    const rawType = typeof req.query.type === 'string' ? req.query.type.toUpperCase() : undefined;
    const validTypes = new Set<PipelineType>([
      'TICKET_TRIAGE',
      'INCIDENT_RESPONSE',
      'KB_SELF_LEARNING',
      'CI_TRIAGE',
      'BUILD_DEPLOY',
      'MERGEGATE',
    ]);
    const typeFilter = rawType && validTypes.has(rawType as PipelineType) ? (rawType as PipelineType) : undefined;

    const runs = await prisma.pipelineRun.findMany({
      where: {
        ...(typeFilter ? { type: typeFilter } : {}),
        ...(req.user?.orgId ? { orgId: req.user.orgId } : {}),
      },
      orderBy: { startedAt: 'desc' },
      take: limit,
      include: {
        decisions: {
          take: 1,
          orderBy: { createdAt: 'desc' },
          include: { humanOverrides: { take: 1 } },
        },
      },
    });

    const visible = req.user!.role === 'ADMIN'
      ? runs
      : runs.filter((r) => {
          const ctx = (r.context as Record<string, unknown>) || {};
          return !ctx.userId || ctx.userId === req.user!.userId;
        });

    res.json(
      visible.map((r) => {
        const ctx = (r.context as Record<string, unknown>) || {};
        const dec = r.decisions?.[0];
        const meta = (ctx.metadata as Record<string, unknown>) || {};
        return {
          id: r.id,
          type: r.type,
          status: r.status,
          startedAt: r.startedAt,
          completedAt: r.completedAt,
          ticketTitle: (ctx.ticketTitle as string | undefined) ?? undefined,
          externalTicketId: (ctx.externalTicketId as string | undefined) ?? undefined,
          alertId: (ctx.alertId as string | undefined) ?? undefined,
          decision: dec?.decision ?? (r.status === 'COMPLETED' ? 'AUTO_RESOLVE' : 'PENDING'),
          ccepScore: dec?.ccepScore ?? null,
          hasOverride: Boolean(dec?.humanOverrides && dec.humanOverrides.length > 0),
          isMockLLM: (meta.isMockLLM as boolean | undefined) ?? undefined,
          llmResponse: (ctx.llmResponse as string | undefined) ?? undefined,
        };
      })
    );
  } catch (error) {
    next(error);
  }
});

/**
 * GET /pipelines/:runId
 * Poll for final result after SSE stream ends.
 * IDOR protection: verified caller ownership unless ADMIN.
 */
pipelineRouter.get('/:runId', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const run = await prisma.pipelineRun.findUnique({
      where: { id: String(req.params.runId) },
      include: {
        stepLogs: { orderBy: { startedAt: 'asc' } },
        decisions: { take: 1, orderBy: { createdAt: 'desc' } },
      },
    });

    if (!run) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Pipeline run not found' });
      return;
    }

    const runContext = (run.context as Record<string, unknown>) || {};
    const runUserId = runContext.userId as string | undefined;

    // Org isolation: an org-scoped run is only visible to members of that org.
    // Legacy runs (orgId null) remain visible to unscoped (legacy) callers.
    if (run.orgId && run.orgId !== req.user!.orgId) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Pipeline run not found' });
      return;
    }

    // IDOR check: if run was created by a specific user, ensure only that user or ADMIN can inspect it
    if (req.user!.role !== 'ADMIN' && runUserId && runUserId !== req.user!.userId) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied to this pipeline run' });
      return;
    }

    const decision = run.decisions?.[0];
    const metadata = (runContext.metadata as Record<string, unknown>) || {};
    const stepResults = (runContext.stepResults as Record<string, { liveHostTelemetry?: unknown }>) || {};
    const liveHostTelemetry = metadata.liveHostTelemetry || stepResults['execute_or_escalate']?.liveHostTelemetry;

    const activePolicy = decision ? null : await getActivePolicy();
    let hasOverride = false;
    let humanConfirmed: { resolved: boolean; note?: string; confirmedAt: string } | null = null;
    if (decision?.id) {
      const [overrideRow, auditRow] = await Promise.all([
        prisma.humanOverride.findUnique({ where: { decisionId: decision.id } }).catch(() => null),
        prisma.auditLog.findFirst({
          where: { entityType: 'Decision', entityId: decision.id, action: 'HUMAN_RESOLUTION_CONFIRMATION' },
          orderBy: { timestamp: 'desc' },
        }).catch(() => null),
      ]);
      hasOverride = Boolean(overrideRow);
      if (auditRow?.after && typeof auditRow.after === 'object') {
        const d = auditRow.after as Record<string, unknown>;
        if (typeof d.resolved === 'boolean') {
          humanConfirmed = {
            resolved: d.resolved,
            note: typeof d.note === 'string' ? d.note : undefined,
            confirmedAt: auditRow.timestamp.toISOString(),
          };
        }
      }
    }

    res.json({
      ...run,
      decisionId: decision?.id ?? null,
      hasOverride,
      humanConfirmed,
      decision: decision?.decision ?? 'PENDING',
      ccepScore: decision?.ccepScore ?? 0,
      threshold: decision?.threshold ?? activePolicy?.threshold ?? config.ccepThreshold,
      executionMode: getExecutionMode(),
      isMockLLM: (metadata.isMockLLM as boolean | undefined) ?? (config.mockMode || !config.geminiApiKey),
      llmResponse: runContext.llmResponse as string | undefined,
      signalBreakdown: decision?.signalBreakdown ?? runContext.signalBreakdown,
      stepResults,
      liveHostTelemetry,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /pipelines/queue/status
 * Telemetry endpoint for Priority Queue depth and active worker concurrency.
 */
pipelineRouter.get('/queue/status', authenticateJWT, (req: AuthenticatedRequest, res: Response) => {
  res.json(pipelineQueue.getQueueStatus());
});

/**
 * GET /pipelines/queue/dlq
 * Dead Letter Queue inspection for failed pipelines.
 */
pipelineRouter.get('/queue/dlq', authenticateJWT, (req: AuthenticatedRequest, res: Response) => {
  res.json({
    count: pipelineQueue.getDLQLength(),
    records: pipelineQueue.getDLQRecords(),
  });
});

/**
 * POST /pipelines/queue/dlq/:jobId/replay
 * Replay a dead-lettered job with Priority 1 (ADMIN only).
 */
pipelineRouter.post(
  '/queue/dlq/:jobId/replay',
  authenticateJWT,
  requireRole('ADMIN'),
  async (req: AuthenticatedRequest, res: Response, next) => {
    try {
      const replayed = await pipelineQueue.replayFromDLQ(String(req.params.jobId));
      if (!replayed) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'DLQ job not found or already replayed' });
        return;
      }
      res.json({ message: 'Job re-enqueued for priority execution', job: replayed });
    } catch (error) {
      next(error);
    }
  }
);

