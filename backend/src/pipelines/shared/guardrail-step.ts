import { Step, PipelineContext } from '../../orchestrator/types.js';
import { scanGuardrails } from '../../guardrails/scanner.js';

export interface MakeGuardrailStepOptions {
  dependsOn?: string[];
  getText?: (ctx: PipelineContext) => string;
  skipWhen?: (ctx: PipelineContext) => { skip: boolean; reason?: unknown };
}

/**
 * Factory creating the shared `run_guardrails` step across all pipelines.
 */
export function makeGuardrailStep(options: MakeGuardrailStepOptions = {}): Step {
  return {
    name: 'run_guardrails',
    tool: 'guardrails',
    action: 'scan',
    maxRetries: 3,
    ...(options.dependsOn !== undefined ? { dependsOn: options.dependsOn } : {}),
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      if (options.skipWhen) {
        const check = options.skipWhen(ctx);
        if (check.skip) {
          ctx.stepResults['run_guardrails'] = { skipped: true, reason: check.reason };
          return ctx;
        }
      }

      const text = options.getText
        ? options.getText(ctx)
        : `${ctx.ticketTitle || ''} ${ctx.ticketDescription || ''} ${ctx.llmResponse || ''}`;
      const scan = scanGuardrails(text);

      ctx.guardrailFlags = scan.flags.map((f) => `${f.category}:${f.patternName}`);
      ctx.guardrailFlagCount = scan.flagCount;
      ctx.normalizedGuardrailScore = scan.normalizedScore;
      ctx.stepResults['run_guardrails'] = scan;

      return ctx;
    },
  };
}
