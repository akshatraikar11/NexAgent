import { prisma } from '../../db/client.js';
import { PipelineContext } from '../../orchestrator/types.js';
import { logger } from '../../utils/logger.js';

export interface RecordDecisionExtra {
  decision?: PipelineContext['decision'];
  shadowOutcome?: PipelineContext['decision'];
  signalBreakdown?: Record<string, unknown>;
  logTag?: string;
}

/**
 * Persists a pipeline's Decision record to PostgreSQL atomically with
 * Category.totalDecisions += 1 whenever a categoryId is associated.
 * Catches DB unavailability/FK errors without aborting pipeline completion.
 */
export async function recordDecision(
  ctx: PipelineContext,
  extra: RecordDecisionExtra = {}
): Promise<void> {
  const tag = extra.logTag || ctx.pipelineType || 'PIPELINE';
  const data = {
    ticketId: ctx.ticketId ?? undefined,
    ...(ctx.categoryId ? { categoryId: ctx.categoryId } : {}),
    ...(typeof ctx.metadata?.orgId === 'string' && ctx.metadata.orgId ? { orgId: ctx.metadata.orgId as string } : {}),
    pipelineRunId: ctx.runId,
    ccepScore: ctx.ccepScore ?? 0,
    threshold: ctx.threshold ?? 0.32,
    decision: extra.decision ?? ctx.decision,
    ...(extra.shadowOutcome !== undefined ? { shadowOutcome: extra.shadowOutcome } : {}),
    modelConfidence: ctx.modelConfidence ?? 0,
    dualModelAgreed: ctx.dualModelAgreed ?? true,
    historicalErrorRate: ctx.historicalErrorRate ?? 0,
    guardrailFlagsCount: ctx.guardrailFlagCount ?? 0,
    normalizedGuardrailScore: ctx.normalizedGuardrailScore ?? 0,
    actionReversibilityWeight: ctx.actionReversibilityWeight ?? 0,
    signalBreakdown: JSON.parse(
      JSON.stringify(extra.signalBreakdown ?? ctx.signalBreakdown ?? {})
    ),
  };

  try {
    if (ctx.categoryId) {
      await prisma.$transaction([
        prisma.decision.create({ data }),
        prisma.category.update({
          where: { id: ctx.categoryId },
          data: { totalDecisions: { increment: 1 } },
        }),
      ]);
    } else {
      await prisma.decision.create({ data });
    }
  } catch (err) {
    logger.warn({ err }, `[${tag}] Could not persist decision to DB`);
  }
}
