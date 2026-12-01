import { Step, PipelineContext } from '../../orchestrator/types.js';
import { computeCCEPScore, CCEPScoreResult } from '../../ccep/scorer.js';
import { loadCCEPWeights, CCEPWeights } from '../../ccep/weights.js';
import { config } from '../../config/index.js';

export interface ActivePolicySnapshot {
  weights: CCEPWeights;
  threshold: number;
  version: number;
}

export interface CCEPSignalInput {
  confidence: number;
  priorErrorRate: number;
  reversibility: number;
  categoryName?: string;
  guardrailFlagCount?: number;
}

export interface MakeCcepEvaluateStepOptions {
  dependsOn?: string[];
  signals: (
    ctx: PipelineContext,
    policy: ActivePolicySnapshot
  ) => CCEPSignalInput | Promise<CCEPSignalInput>;
  postEvaluate?: (
    ctx: PipelineContext,
    scoreResult: CCEPScoreResult
  ) => {
    decision?: PipelineContext['decision'];
    extraStepResult?: Record<string, unknown>;
  };
}

/**
 * Factory creating the shared `ccep_evaluate` step across all decision pipelines.
 * Evaluates weighted risk signals, applies active threshold, and records `policyVersion`.
 */
export function makeCcepEvaluateStep(options: MakeCcepEvaluateStepOptions): Step {
  return {
    name: 'ccep_evaluate',
    tool: 'ccep_engine',
    action: 'score',
    maxRetries: 3,
    ...(options.dependsOn !== undefined ? { dependsOn: options.dependsOn } : {}),
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const weights = loadCCEPWeights();
      const policy: ActivePolicySnapshot = {
        weights,
        threshold: config.ccepThreshold,
        version: 1,
      };

      const sig = await options.signals(ctx, policy);
      const effectiveThreshold = ctx.threshold ?? policy.threshold;
      const guardrailCount = sig.guardrailFlagCount ?? ctx.guardrailFlagCount ?? 0;

      ctx.historicalErrorRate = sig.priorErrorRate;
      ctx.actionReversibilityWeight = sig.reversibility;

      const scoreResult = computeCCEPScore(
        {
          modelConfidence: sig.confidence,
          historicalErrorRate: sig.priorErrorRate,
          guardrailFlagCount: guardrailCount,
          actionReversibilityWeight: sig.reversibility,
        },
        policy.weights,
        effectiveThreshold
      );

      const post = options.postEvaluate ? options.postEvaluate(ctx, scoreResult) : undefined;
      const finalDecision = post?.decision ?? scoreResult.decision;
      const signalBreakdownWithVersion = {
        ...scoreResult.signalBreakdown,
        policyVersion: policy.version,
      };

      ctx.ccepScore = scoreResult.ccepScore;
      ctx.threshold = scoreResult.threshold;
      ctx.decision = finalDecision;
      ctx.signalBreakdown = signalBreakdownWithVersion;
      ctx.stepResults['ccep_evaluate'] = {
        ...scoreResult,
        signalBreakdown: signalBreakdownWithVersion,
        decision: finalDecision,
        ...(post?.extraStepResult || {}),
      };

      return ctx;
    },
  };
}
