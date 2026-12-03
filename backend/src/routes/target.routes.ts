import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authenticateJWT, AuthenticatedRequest } from '../middleware/auth.js';
import { prisma, isDatabaseConnected } from '../db/client.js';
import { buildInitialContext } from '../orchestrator/build-context.js';
import { pipelineQueue } from '../orchestrator/queue/pipeline-queue.service.js';
import { getPipelinePriority } from '../orchestrator/queue/priorities.js';
import { targetStateService, type TargetFaultKey } from '../target-sandbox/target-state.service.js';
import { listTargetMcpTools, callTargetMcpTool } from '../target-sandbox/target-mcp-server.js';

export const targetRouter = Router();

const FaultKeyEnum = z.enum([
  'OUTAGE_DB_POOL',
  'CI_FLAKY_TIMEOUT',
  'CI_REGRESSION',
  'DEPLOY_TRANSIENT',
  'DEPLOY_PROD_CONFIG',
  'PR_CLEAN_DOCS',
  'PR_MERGE_CONFLICT',
  'TICKET_DNS_AUTH',
  'TICKET_BILLING_DISPUTE',
]);

async function enqueueLiveTargetRun(payload: {
  pipelineType: 'INCIDENT_RESPONSE' | 'CI_TRIAGE' | 'BUILD_DEPLOY' | 'MERGEGATE' | 'TICKET_TRIAGE';
  externalTicketId?: string;
  alertId?: string;
  ticketTitle: string;
  ticketDescription: string;
  actionType: string;
  metadata: Record<string, unknown>;
  orgId?: string;
}): Promise<string> {
  let runId: string = crypto.randomUUID();
  if (await isDatabaseConnected()) {
    const run = await prisma.pipelineRun.create({
      data: {
        type: payload.pipelineType,
        status: 'PENDING',
        ...(payload.orgId ? { orgId: payload.orgId } : {}),
        context: JSON.parse(JSON.stringify(payload)),
      },
      select: { id: true },
    });
    runId = run.id;
  }

  const ctx = buildInitialContext(payload.pipelineType, {
    runId,
    externalTicketId: payload.externalTicketId,
    alertId: payload.alertId,
    ticketTitle: payload.ticketTitle,
    ticketDescription: payload.ticketDescription,
    actionType: payload.actionType,
    orgId: payload.orgId,
    metadata: payload.metadata,
  });

  await pipelineQueue.enqueue(payload.pipelineType, ctx, {
    priority: getPipelinePriority(payload.pipelineType),
    maxRetries: 2,
  });

  return runId;
}

/**
 * GET /target/status
 * Public read-only live status of the ShopPulse Customer Website.
 * When ?enforceHttp=1 and the storefront is in OUTAGE_503, responds HTTP 503.
 */
targetRouter.get('/status', (req: Request, res: Response) => {
  const snapshot = targetStateService.getSnapshot();
  if (req.query.enforceHttp === '1' && snapshot.siteHealth === 'OUTAGE_503') {
    res.status(503).json(snapshot);
    return;
  }
  res.json(snapshot);
});

/**
 * GET /target/mcp/tools
 * Queries registered tools directly from the ShopPulse MCP Server via @modelcontextprotocol/sdk.
 */
targetRouter.get('/mcp/tools', authenticateJWT, async (_req: AuthenticatedRequest, res: Response, next) => {
  try {
    const tools = await listTargetMcpTools();
    res.json({
      serverName: 'shoppulse-target-mcp-server',
      protocol: '@modelcontextprotocol/sdk',
      transport: 'InMemoryTransport (linked JSON-RPC)',
      tools,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /target/checkout
 * Simulates an end-user checkout attempt on the Customer Website.
 * Returns HTTP 503 when checkoutApi is down, 502 when auth/DNS is degraded, or 200 OK when healthy.
 */
targetRouter.post('/checkout', authenticateJWT, (req: AuthenticatedRequest, res: Response) => {
  const promoCode = typeof req.body?.promoCode === 'string' ? req.body.promoCode.trim() : undefined;
  const result = targetStateService.simulateCustomerCheckout(promoCode);
  res.status(result.httpStatus).json(result);
});

/**
 * POST /target/tickets
 * Customer submits a live support ticket directly from the Customer Website Help widget.
 * If autoTrigger=true, immediately fires a live TICKET_TRIAGE pipeline against the ticket via MCP.
 */
targetRouter.post('/tickets', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const schema = z.object({
      title: z.string().min(3).max(200),
      description: z.string().min(3).max(2000),
      category: z.string().optional(),
      priority: z.string().optional(),
      autoTrigger: z.boolean().optional(),
    });
    const input = schema.parse(req.body);
    const ticket = targetStateService.submitCustomerTicket(input);

    let triggeredRunId: string | undefined;
    if (input.autoTrigger) {
      triggeredRunId = await enqueueLiveTargetRun({
        pipelineType: 'TICKET_TRIAGE',
        externalTicketId: ticket.key,
        ticketTitle: ticket.title,
        ticketDescription: ticket.description,
        actionType: input.category === 'BILLING' ? 'jira_comment' : 'slack_notification',
        orgId: req.user?.orgId,
        metadata: {
          liveTarget: true,
          category: ticket.category,
          ticketId: ticket.key,
        },
      });
    }

    res.status(201).json({
      ticket,
      triggeredRunId,
      snapshot: targetStateService.getSnapshot(),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /target/inject
 * Injects a real fault, outage, CI failure, build failure, PR conflict, or support incident
 * on the ShopPulse Customer Website. Optionally auto-triggers NexAgent to solve it via MCP.
 */
targetRouter.post('/inject', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const schema = z.object({
      faultKey: FaultKeyEnum,
      autoTrigger: z.boolean().optional(),
    });
    const input = schema.parse(req.body);
    const injected = targetStateService.injectFault(input.faultKey as TargetFaultKey);

    let triggeredRunId: string | undefined;
    if (input.autoTrigger) {
      triggeredRunId = await enqueueLiveTargetRun({
        ...injected.suggestedPayload,
        orgId: req.user?.orgId,
      });
    }

    res.status(200).json({
      ...injected,
      triggeredRunId,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /target/reset
 * Restores ShopPulse Customer Website to clean baseline state.
 */
targetRouter.post('/reset', authenticateJWT, (_req: AuthenticatedRequest, res: Response) => {
  const snapshot = targetStateService.resetAll();
  res.json({ reset: true, snapshot });
});

/**
 * POST /target/mcp/call
 * Direct MCP tool test endpoint backed by callTargetMcpTool().
 */
targetRouter.post('/mcp/call', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const schema = z.object({
      toolName: z.string().min(1),
      args: z.record(z.unknown()).optional(),
    });
    const { toolName, args } = schema.parse(req.body);
    const result = await callTargetMcpTool(toolName, args ?? {});
    res.json({ toolName, result, snapshot: targetStateService.getSnapshot() });
  } catch (err) {
    next(err);
  }
});
