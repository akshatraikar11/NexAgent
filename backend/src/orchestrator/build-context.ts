import { PipelineContext, PipelineType } from './types.js';

export interface BuildInitialContextInput {
  runId: string;
  ticketId?: string;
  externalTicketId?: string;
  alertId?: string;
  ticketTitle?: string;
  ticketDescription?: string;
  llmResponse?: string;
  category?: string;
  categoryId?: string;
  actionType?: string;
  threshold?: number;
  orgId?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Builds the canonical initial PipelineContext for both API-triggered and
 * webhook-triggered pipeline runs, avoiding duplicated literal boilerplate.
 * Does NOT bake `threshold` into context unless the caller explicitly provides an override,
 * so live DB Settings changes take effect immediately at execution time.
 */
export function buildInitialContext(
  pipelineType: PipelineType,
  input: BuildInitialContextInput
): PipelineContext {
  const hasExplicitThreshold = typeof input.threshold === 'number';
  const metadata: Record<string, unknown> = {
    ...(input.metadata || {}),
    constructedViaBuildContext: true,
  };
  if (input.orgId) metadata.orgId = input.orgId;
  if (hasExplicitThreshold) {
    metadata.explicitThreshold = true;
  }

  return {
    runId: input.runId,
    pipelineType,
    ticketId: input.ticketId,
    externalTicketId: input.externalTicketId,
    alertId: input.alertId,
    ticketTitle: input.ticketTitle,
    ticketDescription: input.ticketDescription,
    category: input.category,
    categoryId: input.categoryId,
    actionType: input.actionType,
    ...(hasExplicitThreshold ? { threshold: input.threshold } : {}),
    kbMatches: [],
    llmResponse: input.llmResponse ?? '',
    geminiConfidence: 0,
    groqConfidence: 0,
    cosineSimilarity: 0,
    modelConfidence: 0,
    dualModelAgreed: true,
    guardrailFlags: [],
    guardrailFlagCount: 0,
    normalizedGuardrailScore: 0,
    historicalErrorRate: 0,
    actionReversibilityWeight: 0,
    ccepScore: 0,
    decision: 'PENDING',
    stepResults: {},
    metadata,
  };
}
