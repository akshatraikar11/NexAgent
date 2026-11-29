import { PipelineType } from '../types.js';

/**
 * Enterprise Priority Tiers for Pipeline Execution
 * Lower number = higher priority in the MinHeap queue.
 *
 * Tier 1 (P0/P1): Live outages, critical production alerts (preempts all other jobs)
 * Tier 2 (P1/P2): Developer blocking workflows (CI test triage, build/deploy failures)
 * Tier 3 (P2/P3): Standard IT operations & asynchronous review (Ticket Triage, MergeGate)
 * Tier 4 (P3/P4): Background maintenance & self-learning (KB vector ingestion)
 */
export const PIPELINE_PRIORITIES: Record<PipelineType | string, number> = {
  INCIDENT_RESPONSE: 1,
  CI_TRIAGE: 2,
  BUILD_DEPLOY: 2,
  TICKET_TRIAGE: 3,
  MERGEGATE: 3,
  KB_SELF_LEARNING: 4,
};

/**
 * Returns the priority tier for a given pipeline type.
 * Defaults to Tier 3 (standard priority) if unspecified.
 */
export function getPipelinePriority(pipelineType: PipelineType | string): number {
  return PIPELINE_PRIORITIES[pipelineType] ?? 3;
}

