import { Step, PipelineContext } from '../../orchestrator/types.js';
import { computeCCEPScore, CCEPScoreResult } from '../../ccep/scorer.js';
import { ActivePolicy, getActivePolicy } from '../../ccep/policy.js';
import { ensureCategory, getBlendedErrorRate } from '../../ccep/signals.js';

export type ActivePolicySnapshot = ActivePolicy;

export interface CCEPSignalInput {
  confidence: number;
  priorErrorRate: number;
  reversibility: number;
  categoryName?: string;
  categoryDescription?: string;
  priorStrength?: number;
  minErrorRate?: number;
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
 * Loads active DB/fallback policy, resolves category & blended error rate,
 * computes CCEP score, and stamps `policyVersion` into `signalBreakdown`.
 */
export function makeCcepEvaluateStep(options: MakeCcepEvaluateStepOptions): Step {
  return {
    name: 'ccep_evaluate',
    tool: 'ccep_engine',
    action: 'score',
    maxRetries: 3,
    ...(options.dependsOn !== undefined ? { dependsOn: options.dependsOn } : {}),
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const policy = await getActivePolicy();

      const sig = await options.signals(ctx, policy);

      // Ensure category association exists so SECI feedback closes across all pipelines
      const categoryName = sig.categoryName ?? ctx.category;
      if (categoryName) {
        ctx.category = categoryName;
        if (!ctx.categoryId) {
          const cat = await ensureCategory(categoryName, sig.categoryDescription);
          if (cat) ctx.categoryId = cat.id;
        }
      }

      let historicalErrorRate = await getBlendedErrorRate(
        ctx.categoryId || categoryName,
        sig.priorErrorRate,
        sig.priorStrength ?? 10
      );
      if (sig.minErrorRate !== undefined) {
        historicalErrorRate = Math.max(historicalErrorRate, sig.minErrorRate);
      }

      // Only respect ctx.threshold if explicitly supplied (or constructed directly by non-queue unit tests)
      const builtAtEnqueue = ctx.metadata?.constructedViaBuildContext === true;
      const hasExplicitOverride =
        ctx.metadata?.explicitThreshold === true ||
        (!builtAtEnqueue && typeof ctx.threshold === 'number');
      const effectiveThreshold =
        hasExplicitOverride && typeof ctx.threshold === 'number'
          ? ctx.threshold
          : policy.threshold;

      const guardrailCount = sig.guardrailFlagCount ?? ctx.guardrailFlagCount ?? 0;

      ctx.historicalErrorRate = historicalErrorRate;
      ctx.actionReversibilityWeight = sig.reversibility;
      ctx.guardrailFlagCount = guardrailCount;

      const scoreResult = computeCCEPScore(
        {
          modelConfidence: sig.confidence,
          historicalErrorRate,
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
      ctx.normalizedGuardrailScore = scoreResult.signalBreakdown.normalizedGuardrailScore;
      ctx.decision = finalDecision;
      ctx.signalBreakdown = signalBreakdownWithVersion;
      ctx.stepResults['ccep_evaluate'] = {
        ...scoreResult,
        signalBreakdown: signalBreakdownWithVersion,
        decision: finalDecision,
        policyVersion: policy.version,
        ...(post?.extraStepResult || {}),
        log: `CCEP ${scoreResult.ccepScore.toFixed(4)} vs threshold ${effectiveThreshold.toFixed(2)} -> ${finalDecision}`,
      };

      return ctx;
    },
  };
}
