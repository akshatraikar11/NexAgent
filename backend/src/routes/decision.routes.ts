import { Router, Response } from 'express';
import { z } from 'zod';
import { prisma, withOrgContext } from '../db/client.js';
import { OverrideDecisionInputSchema } from '../schemas/decision.schema.js';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { createNotification } from './notifications.routes.js';
import { callTargetMcpTool } from '../target-sandbox/target-mcp-server.js';

export const decisionRouter = Router();

const ConfirmResolutionSchema = z.object({
  resolved: z.boolean(),
  note: z.string().max(1000).optional(),
});

async function resolveTargetCategoryId(decision: {
  categoryId: string | null;
  ticket?: { categoryId: string } | null;
  pipelineRun?: { context: unknown } | null;
}): Promise<string | null> {
  const runCtx = (decision.pipelineRun?.context as Record<string, unknown> | undefined) || {};
  let targetCategoryId: string | null =
    decision.categoryId ??
    decision.ticket?.categoryId ??
    (typeof runCtx.categoryId === 'string' ? runCtx.categoryId : null);

  if (!targetCategoryId && typeof runCtx.category === 'string') {
    const catByName = await prisma.category.findFirst({
      where: { name: { equals: runCtx.category, mode: 'insensitive' } },
      select: { id: true },
    });
    if (catByName) targetCategoryId = catByName.id;
  }
  return targetCategoryId;
}

decisionRouter.get('/', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const page  = Math.max(1, parseInt(String(req.query.page  ?? '1'), 10));
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? '50'), 10)));
    const skip  = (page - 1) * limit;

    // Org isolation: members of an org only see that org's decisions.
    // Legacy unscoped callers (no membership / no orgId claim) see everything (single-tenant compat).
    const callerOrgId = req.user?.orgId;
    const [decisions, total] = await withOrgContext(callerOrgId, async (tx) => {
      const rows = await tx.decision.findMany({
        ...(callerOrgId ? { where: { orgId: callerOrgId } } : {}),
        orderBy: { createdAt: 'desc' },
        include: {
          ticket: true,
          humanOverrides: { include: { operator: true } },
          pipelineRun: { select: { id: true, type: true, context: true } },
        },
        take: limit,
        skip,
      });
      const count = await tx.decision.count({ ...(callerOrgId ? { where: { orgId: callerOrgId } } : {}) });
      return [rows, count] as const;
    });

    res.json({ data: decisions, total, page, limit, pages: Math.ceil(total / limit) });
  } catch (error) {
    next(error);
  }
});

decisionRouter.post('/:id/override', authenticateJWT, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = OverrideDecisionInputSchema.parse(req.body);
    const decisionId = String(req.params.id);

    const decision = await prisma.decision.findUnique({
      where: { id: decisionId },
      include: {
        ticket: true,
        pipelineRun: { select: { type: true, context: true } },
      },
    });

    if (!decision) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Decision not found' });
      return;
    }

    // Org isolation: an org-scoped decision can only be overridden by that org's members.
    if (decision.orgId && decision.orgId !== req.user?.orgId) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Decision not found' });
      return;
    }

    const runCtx = (decision.pipelineRun?.context as Record<string, unknown> | undefined) || {};
    const targetCategoryId = await resolveTargetCategoryId(decision);

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.humanOverride.findUnique({
        where: { decisionId },
      });

      if (existing) {
        return { override: existing, created: false };
      }

      const actorExists = req.user?.userId
        ? await tx.user.findUnique({ where: { id: req.user.userId }, select: { id: true } })
        : null;
      const actorId = actorExists?.id;

      const override = await tx.humanOverride.create({
        data: {
          decisionId,
          ...(actorId ? { operatorId: actorId } : {}),
          originalDecision: decision.decision,
          overriddenDecision: input.overriddenDecision,
          reason: input.reason,
        },
      });

      if (targetCategoryId) {
        const cat = await tx.category.findUnique({ where: { id: targetCategoryId } });
        if (cat) {
          const nextTotal = Math.max(cat.totalDecisions, cat.overrideCount + 1);
          const nextOverride = Math.min(nextTotal, cat.overrideCount + 1);
          await tx.category.update({
            where: { id: targetCategoryId },
            data: {
              overrideCount: nextOverride,
              totalDecisions: nextTotal,
            },
          });
        }
      }

      await tx.auditLog.create({
        data: {
          ticketId: decision.ticketId ?? undefined,
          ...(actorId ? { actorId } : {}),
          action: 'HUMAN_OVERRIDE',
          entityType: 'Decision',
          entityId: decisionId,
          before: JSON.parse(JSON.stringify({ decision: decision.decision })),
          after: JSON.parse(JSON.stringify({ decision: input.overriddenDecision, reason: input.reason })),
        },
      });

      return { override, created: true };
    });

    if (result.created) {
      const runMeta = (runCtx.metadata as Record<string, unknown> | undefined) || {};
      if (input.overriddenDecision === 'AUTO_RESOLVE' && runMeta.liveTarget === true) {
        try {
          const pType = decision.pipelineRun?.type;
          if (pType === 'INCIDENT_RESPONSE') {
            const alertId = String(runCtx.alertId || runMeta.alertId || 'TARGET-INC-503');
            if (/deploy|config/i.test(String(runCtx.ticketTitle || ''))) {
              await callTargetMcpTool('target_rollback_deployment', { incidentId: alertId, reason: input.reason });
            } else {
              await callTargetMcpTool('target_drain_db_pool_and_restart', { incidentId: alertId, reason: input.reason });
            }
          } else if (pType === 'CI_TRIAGE') {
            const runId = String(runMeta.ciRunId || 'RUN-702');
            await callTargetMcpTool('target_retry_ci_job', { runId });
          } else if (pType === 'BUILD_DEPLOY') {
            const buildId = String(runMeta.buildId || 'BUILD-802');
            await callTargetMcpTool('target_retry_deploy_build', { buildId });
          } else if (pType === 'TICKET_TRIAGE') {
            const ticketId = String(runCtx.externalTicketId || runMeta.ticketId || 'SHOP-301');
            await callTargetMcpTool('target_comment_ticket', {
              ticketId,
              status: 'RESOLVED',
              comment: `Approved by operator: ${input.reason}`,
            });
          } else if (pType === 'MERGEGATE' && runMeta.prNumber) {
            await callTargetMcpTool('target_merge_pr', { prNumber: Number(runMeta.prNumber) });
          }
        } catch {
          // Non-fatal: human override still succeeded in DB
        }
      }

      await createNotification({
        type: 'OVERRIDE',
        title: `Decision overridden → ${input.overriddenDecision}`,
        body: `Operator manually changed decision from ${decision.decision} to ${input.overriddenDecision}. Reason: ${input.reason}`,
        severity: 'WARNING',
        entityType: 'Decision',
        entityId: decisionId,
      }).catch(() => {}); // non-blocking

      res.status(201).json(result.override);
      return;
    }

    res.status(200).json(result.override);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /decisions/:id/confirm
 * Captures human/requester fix verification feedback ("Did this fix the issue?"):
 * - resolved=true  -> confirms RESOLVED status + writes verified audit entry.
 * - resolved=false -> records HumanOverride (AUTO_RESOLVE -> ESCALATE), increments
 *                     category overrideCount for CCEP feedback learning, and reopens ticket.
 */
decisionRouter.post('/:id/confirm', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = ConfirmResolutionSchema.parse(req.body);
    const decisionId = String(req.params.id);

    const decision = await prisma.decision.findUnique({
      where: { id: decisionId },
      include: {
        ticket: true,
        pipelineRun: { select: { id: true, type: true, context: true } },
      },
    });

    if (!decision) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Decision not found' });
      return;
    }

    if (decision.orgId && decision.orgId !== req.user?.orgId) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Decision not found' });
      return;
    }

    const targetCategoryId = await resolveTargetCategoryId(decision);
    const noteText =
      input.note?.trim() ||
      (input.resolved
        ? 'Requester/operator confirmed issue was resolved by automated remediation.'
        : 'Requester/operator reported issue persisted after auto-remediation; reopened and escalated.');

    const outcome = await prisma.$transaction(async (tx) => {
      const actorExists = req.user?.userId
        ? await tx.user.findUnique({ where: { id: req.user.userId }, select: { id: true } })
        : null;
      const actorId = actorExists?.id;

      let overrideCreated = false;
      if (!input.resolved) {
        const existingOverride = await tx.humanOverride.findUnique({ where: { decisionId } });
        if (!existingOverride) {
          await tx.humanOverride.create({
            data: {
              decisionId,
              ...(actorId ? { operatorId: actorId } : {}),
              originalDecision: decision.decision,
              overriddenDecision: 'ESCALATE',
              reason: noteText,
            },
          });
          overrideCreated = true;

          if (targetCategoryId) {
            const cat = await tx.category.findUnique({ where: { id: targetCategoryId } });
            if (cat) {
              const nextTotal = Math.max(cat.totalDecisions, cat.overrideCount + 1);
              const nextOverride = Math.min(nextTotal, cat.overrideCount + 1);
              await tx.category.update({
                where: { id: targetCategoryId },
                data: {
                  overrideCount: nextOverride,
                  totalDecisions: nextTotal,
                },
              });
            }
          }
        }
      }

      if (decision.ticketId) {
        await tx.ticket.update({
          where: { id: decision.ticketId },
          data: { status: input.resolved ? 'RESOLVED' : 'ESCALATED' },
        });
      }

      await tx.auditLog.create({
        data: {
          ticketId: decision.ticketId ?? undefined,
          ...(actorId ? { actorId } : {}),
          action: 'HUMAN_RESOLUTION_CONFIRMATION',
          entityType: 'Decision',
          entityId: decisionId,
          before: JSON.parse(
            JSON.stringify({
              status: decision.ticket?.status ?? 'OPEN',
              decision: decision.decision,
            })
          ),
          after: JSON.parse(
            JSON.stringify({
              resolved: input.resolved,
              ticketStatus: input.resolved ? 'RESOLVED' : 'ESCALATED',
              overrideCreated,
              note: noteText,
            })
          ),
        },
      });

      return {
        confirmed: true,
        resolved: input.resolved,
        overrideCreated,
        ticketStatus: input.resolved ? 'RESOLVED' : 'ESCALATED',
        note: noteText,
      };
    });

    if (!input.resolved) {
      await createNotification({
        type: 'OVERRIDE',
        title: 'Auto-remediation reported unresolved -> Reopened',
        body: `Decision ${decisionId} marked unresolved by user/operator and reopened for escalation. ${noteText}`,
        severity: 'WARNING',
        entityType: 'Decision',
        entityId: decisionId,
      }).catch(() => {});
    }

    res.json({
      decisionId,
      ticketId: decision.ticketId,
      ...outcome,
    });
  } catch (error) {
    next(error);
  }
});
