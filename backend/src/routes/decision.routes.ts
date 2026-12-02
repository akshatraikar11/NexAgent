import { Router, Response } from 'express';
import { prisma, withOrgContext } from '../db/client.js';
import { OverrideDecisionInputSchema } from '../schemas/decision.schema.js';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { createNotification } from './notifications.routes.js';

export const decisionRouter = Router();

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
        pipelineRun: { select: { context: true } },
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
