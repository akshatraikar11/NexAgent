import { PipelineContext, PipelineType } from './types.js';
import { config } from '../config/index.js';
import { MERGEGATE_THRESHOLD } from '../ccep/constants.js';

export interface BuildInitialContextInput {
  runId: string;
  ticketId?: string;
  externalTicketId?: string;
  alertId?: string;
  ticketTitle?: string;
  ticketDescription?: string;
  category?: string;
  categoryId?: string;
  actionType?: string;
  threshold?: number;
  metadata?: Record<string, unknown>;
}

/**
 * Builds the canonical initial PipelineContext for both API-triggered and
 * webhook-triggered pipeline runs, avoiding duplicated literal boilerplate.
 */
export function buildInitialContext(
  pipelineType: PipelineType,
  input: BuildInitialContextInput
): PipelineContext {
  const defaultThreshold =
    pipelineType === 'MERGEGATE' ? MERGEGATE_THRESHOLD : config.ccepThreshold;
  const hasExplicitThreshold = typeof input.threshold === 'number';
  const metadata: Record<string, unknown> = { ...(input.metadata || {}) };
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
    threshold: input.threshold ?? defaultThreshold,
    kbMatches: [],
    llmResponse: '',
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
