import { Step, PipelineContext } from './types.js';
import { RetryableError, FatalError } from './errors.js';
import { prisma, isDatabaseConnected } from '../db/client.js';
import { sseManager } from '../sse/manager.js';
import { logger } from '../utils/logger.js';
import { traceCCEPDecision, withStepSpan } from '../observability/langfuse.js';
import { DAGPlanner } from './dag.js';
import { getExecutionMode } from '../ccep/types.js';
import { recordDecision } from '../pipelines/shared/record-decision.js';
import { attachFixReport } from '../agency/fix-report.js';

export interface RunPipelineOptions {
  backoffBaseMs?: number; // Base delay for exponential backoff (default: 1000ms, set smaller in tests)
  rethrowOnFailure?: boolean; // Re-throw fatal step error after recording FAILED state (used by queue worker)
}

function assignChangedKeys(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  baseline: Record<string, unknown>
): void {
  for (const [k, v] of Object.entries(source)) {
    if (v !== baseline[k]) {
      target[k] = v;
    }
  }
}

function mergeContext(target: PipelineContext, source: PipelineContext, baseline: PipelineContext): void {
  assignChangedKeys(target.stepResults, source.stepResults, baseline.stepResults);
  assignChangedKeys(target.metadata, source.metadata, baseline.metadata);

  if (source.kbMatches !== baseline.kbMatches) target.kbMatches = source.kbMatches;
  if (source.llmResponse !== baseline.llmResponse) target.llmResponse = source.llmResponse;
  if (source.geminiConfidence !== baseline.geminiConfidence) target.geminiConfidence = source.geminiConfidence;
  if (source.groqConfidence !== baseline.groqConfidence) target.groqConfidence = source.groqConfidence;
  if (source.cosineSimilarity !== baseline.cosineSimilarity) target.cosineSimilarity = source.cosineSimilarity;
  if (source.modelConfidence !== baseline.modelConfidence) target.modelConfidence = source.modelConfidence;
  if (source.dualModelAgreed !== baseline.dualModelAgreed) target.dualModelAgreed = source.dualModelAgreed;
  if (source.guardrailFlags !== baseline.guardrailFlags) target.guardrailFlags = source.guardrailFlags;
  if (source.guardrailFlagCount !== baseline.guardrailFlagCount) target.guardrailFlagCount = source.guardrailFlagCount;
  if (source.normalizedGuardrailScore !== baseline.normalizedGuardrailScore) target.normalizedGuardrailScore = source.normalizedGuardrailScore;
  if (source.historicalErrorRate !== baseline.historicalErrorRate) target.historicalErrorRate = source.historicalErrorRate;
  if (source.actionReversibilityWeight !== baseline.actionReversibilityWeight) target.actionReversibilityWeight = source.actionReversibilityWeight;
  if (source.ccepScore !== baseline.ccepScore) target.ccepScore = source.ccepScore;
  if (source.threshold !== baseline.threshold) target.threshold = source.threshold;
  if (source.decision !== baseline.decision && source.decision !== 'PENDING') target.decision = source.decision;
  if (source.signalBreakdown !== baseline.signalBreakdown) target.signalBreakdown = source.signalBreakdown;
  if (source.categoryId !== baseline.categoryId) target.categoryId = source.categoryId;
  if (source.category !== baseline.category) target.category = source.category;
  if (source.ticketId !== baseline.ticketId) target.ticketId = source.ticketId;
  if (source.externalTicketId !== baseline.externalTicketId) target.externalTicketId = source.externalTicketId;
  if (source.alertId !== baseline.alertId) target.alertId = source.alertId;
  if (source.ticketTitle !== baseline.ticketTitle) target.ticketTitle = source.ticketTitle;
  if (source.ticketDescription !== baseline.ticketDescription) target.ticketDescription = source.ticketDescription;
  if (source.actionType !== baseline.actionType) target.actionType = source.actionType;
}

async function executeStep(
  step: Step,
  contextSnapshot: PipelineContext,
  runId: string,
  backoffBaseMs: number,
  dbConnected: boolean
): Promise<PipelineContext> {
  let attempt = 0;
  const maxRetries = step.maxRetries ?? 3;
  let stepCompleted = false;
  let context = {
    ...contextSnapshot,
    stepResults: { ...contextSnapshot.stepResults },
    metadata: { ...contextSnapshot.metadata },
  };

  // Create StepLog entry in DB
  let stepLogId: string | null = null;
  if (dbConnected) {
    try {
      const stepLog = await prisma.stepLog.create({
        data: {
          pipelineRunId: runId,
          stepName: step.name,
          status: 'RUNNING',
          input: JSON.parse(JSON.stringify(context.stepResults)),
          startedAt: new Date(),
        },
      });
      stepLogId = stepLog.id;
    } catch (err) {
      logger.warn({ err }, `[ORCHESTRATOR] Could not create StepLog for step: ${step.name}, runId: ${runId}`);
    }
  }

  // Emit SSE event: STARTED
  sseManager.emitEvent(runId, {
    runId,
    stepName: step.name,
    status: 'STARTED',
    timestamp: new Date().toISOString(),
  });

  while (!stepCompleted) {
    attempt++;
    try {
      logger.info(`[ORCHESTRATOR] Executing step: ${step.name} (Attempt ${attempt}/${maxRetries + 1}) for runId: ${runId}`);

      await withStepSpan(
        {
          runId,
          stepName: step.name,
          tool: step.tool,
          action: step.action,
          attempt,
        },
        async () => {
          const isLiveSandboxTarget =
            context.metadata?.['liveTarget'] === true ||
            context.metadata?.['executeActions'] === true;
          if (step.name === 'execute_or_escalate' && getExecutionMode() === 'shadow' && !isLiveSandboxTarget) {
            logger.info(`[ORCHESTRATOR-SHADOW] Intercepted execute_or_escalate for runId: ${runId}; bypassing external side-effects in shadow mode.`);
            context.metadata['shadowMode'] = true;
            context.metadata['shadowOutcome'] = context.decision;
            context.stepResults['execute_or_escalate'] = {
              action: 'SHADOW_MODE_EVALUATED',
              shadowOutcome: context.decision,
              bypassedSideEffects: true,
              shadowReason: 'Execution mode is SHADOW — decision evaluated and logged without mutating external systems (Jira/GitHub/Slack/Host).',
              log: `Shadow mode: evaluated ${context.decision} (CCEP ${(context.ccepScore ?? 0).toFixed(4)} vs threshold ${(context.threshold ?? 0.32).toFixed(2)}) — external side effects held`,
            };
            if (dbConnected) {
              await recordDecision(context, {
                shadowOutcome: context.decision,
                logTag: 'ORCHESTRATOR-SHADOW',
              });
            }
          } else {
            context = await step.execute(context);
          }
        }
      );
      stepCompleted = true;

      if (step.name === 'execute_or_escalate') {
        attachFixReport(context);
      }

      if (step.name === 'ccep_evaluate' && context.ccepScore !== undefined) {
        traceCCEPDecision({
          runId,
          ccepScore: context.ccepScore,
          threshold: context.threshold ?? 0.32,
          decision: context.decision,
          modelConfidence: context.modelConfidence,
          dualModelAgreed: context.dualModelAgreed,
          cosineSimilarity: context.cosineSimilarity,
          historicalErrorRate: context.historicalErrorRate,
          guardrailFlagCount: context.guardrailFlagCount,
          actionReversibilityWeight: context.actionReversibilityWeight,
          signalBreakdown: context.signalBreakdown,
        });
      }

      // Persist step success in StepLog
      if (dbConnected && stepLogId) {
        try {
          await prisma.stepLog.update({
            where: { id: stepLogId },
            data: {
              status: 'COMPLETED',
              output: JSON.parse(JSON.stringify(context.stepResults[step.name] ?? {})),
              completedAt: new Date(),
              retryCount: attempt - 1,
            },
          });
        } catch (err) {
          logger.warn({ err }, `[ORCHESTRATOR] Could not update StepLog (COMPLETED) for step: ${step.name}`);
        }
      }

      // Emit SSE event: COMPLETED
      sseManager.emitEvent(runId, {
        runId,
        stepName: step.name,
        status: 'COMPLETED',
        timestamp: new Date().toISOString(),
        data: context.stepResults[step.name],
      });

      return context;
    } catch (err: unknown) {
      let currentError = err;

      if (currentError instanceof RetryableError) {
        logger.warn(`[ORCHESTRATOR] RetryableError in step ${step.name} (Attempt ${attempt}): ${currentError.message}`);

        if (attempt <= maxRetries) {
          const delay = backoffBaseMs * Math.pow(2, attempt - 1);
          logger.info(`[ORCHESTRATOR] Retrying step ${step.name} in ${delay}ms...`);

          sseManager.emitEvent(runId, {
            runId,
            stepName: step.name,
            status: 'RETRYING',
            timestamp: new Date().toISOString(),
            data: { attempt, delay, error: currentError.message },
          });

          await new Promise((resolve) => setTimeout(resolve, delay));
          continue; // Retry step loop
        } else {
          logger.error(`[ORCHESTRATOR] Step ${step.name} exhausted all ${maxRetries} retries. Converting to FatalError.`);
          currentError = new FatalError(`Exhausted retries (${maxRetries}): ${currentError.message}`, step.name);
        }
      }

      // Handle FatalError or non-retryable error
      const errorMessage = currentError instanceof Error ? currentError.message : String(currentError);
      logger.error(`[ORCHESTRATOR] Fatal error in step ${step.name} for runId ${runId}: ${errorMessage}`);

      // Update StepLog
      if (dbConnected && stepLogId) {
        try {
          await prisma.stepLog.update({
            where: { id: stepLogId },
            data: {
              status: 'FAILED',
              error: errorMessage,
              completedAt: new Date(),
              retryCount: attempt - 1,
            },
          });
        } catch (dbErr) {
          logger.warn({ dbErr }, `[ORCHESTRATOR] Could not update StepLog (FAILED) for step: ${step.name}`);
        }
      }

      // Emit SSE event: FAILED
      sseManager.emitEvent(runId, {
        runId,
        stepName: step.name,
        status: 'FAILED',
        timestamp: new Date().toISOString(),
        data: { error: errorMessage },
      });

      throw new FatalError(errorMessage, step.name);
    }
  }

  return context;
}

export async function runPipeline(
  steps: Step[],
  initialContext: PipelineContext,
  options: RunPipelineOptions = {}
): Promise<PipelineContext> {
  const backoffBaseMs = options.backoffBaseMs ?? 1000;
  let context = { ...initialContext };
  const runId = context.runId;

  // Plan execution waves using Kahn's algorithm (DAG topological sorting)
  const waves = DAGPlanner.planWaves(steps);
  logger.info(`[ORCHESTRATOR] Starting pipeline runId: ${runId} with ${steps.length} steps in ${waves.length} waves.`);

  const dbConnected = await isDatabaseConnected();

  // Update PipelineRun status to RUNNING in database if DB is connected
  if (dbConnected) {
    try {
      await prisma.pipelineRun.update({
        where: { id: runId },
        data: { status: 'RUNNING', startedAt: new Date() },
      });
    } catch (err) {
      logger.warn({ err }, `[ORCHESTRATOR] Could not update PipelineRun status in DB`);
    }
  }

  for (const wave of waves) {
    // Update PipelineRun currentStep in DB (list of step names in the current wave)
    const waveStepNames = wave.map((s) => s.name).join(', ');
    if (dbConnected) {
      try {
        await prisma.pipelineRun.update({
          where: { id: runId },
          data: { currentStep: waveStepNames, context: JSON.parse(JSON.stringify(context)) },
        });
      } catch (err) {
        logger.warn({ err }, `[ORCHESTRATOR] Could not update PipelineRun.currentStep for runId: ${runId}`);
      }
    }

    try {
      if (wave.length === 1) {
        // Sequential single-step wave
        context = await executeStep(wave[0], context, runId, backoffBaseMs, dbConnected);
      } else {
        // Concurrent multi-step wave via Promise.all
        logger.info(`[ORCHESTRATOR] Executing wave with ${wave.length} parallel steps: ${waveStepNames}`);
        const waveBaseline: PipelineContext = {
          ...context,
          stepResults: { ...context.stepResults },
          metadata: { ...context.metadata },
        };
        const results = await Promise.all(
          wave.map((step) => executeStep(step, context, runId, backoffBaseMs, dbConnected))
        );
        for (const res of results) {
          mergeContext(context, res, waveBaseline);
        }
      }
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const failedStepName = err instanceof FatalError ? err.stepName : waveStepNames;

      // Update PipelineRun to FAILED
      if (dbConnected) {
        try {
          await prisma.pipelineRun.update({
            where: { id: runId },
            data: {
              status: 'FAILED',
              error: errorMessage,
              completedAt: new Date(),
              context: JSON.parse(JSON.stringify(context)),
            },
          });
        } catch (dbErr) {
          logger.warn({ dbErr }, `[ORCHESTRATOR] Could not update PipelineRun to FAILED for runId: ${runId}`);
        }
      }

      // Set context decision to ESCALATE on failure
      context.decision = 'ESCALATE';
      context.metadata.error = errorMessage;
      context.metadata.failedAtStep = failedStepName;

      // Emit final pipeline FAILED event directly via SSE so listeners terminate cleanly
      sseManager.emitEvent(runId, {
        runId,
        stepName: 'pipeline',
        status: 'FAILED',
        timestamp: new Date().toISOString(),
        data: {
          decision: context.decision,
          error: errorMessage,
          failedAtStep: failedStepName,
        },
      });
      sseManager.scheduleCleanup(runId);

      if (options.rethrowOnFailure) {
        throw err instanceof Error ? err : new Error(errorMessage);
      }

      // Halt pipeline execution and return context
      return context;
    }
  }

  // Update PipelineRun to COMPLETED
  if (dbConnected) {
    try {
      await prisma.pipelineRun.update({
        where: { id: runId },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          context: JSON.parse(JSON.stringify(context)),
        },
      });
    } catch (err) {
      logger.warn({ err }, `[ORCHESTRATOR] Could not update PipelineRun to COMPLETED for runId: ${runId}`);
    }
  }

  logger.info(`[ORCHESTRATOR] Successfully completed pipeline runId: ${runId}. Final decision: ${context.decision}`);

  // Emit final pipeline COMPLETED event directly via SSE
  sseManager.emitEvent(runId, {
    runId,
    stepName: 'pipeline',
    status: 'COMPLETED',
    timestamp: new Date().toISOString(),
    data: {
      decision: context.decision,
      ccepScore: context.ccepScore,
      threshold: context.threshold,
      executionMode: getExecutionMode(),
      isMockLLM: (context.metadata?.['isMockLLM'] as boolean | undefined) ?? false,
      llmResponse: context.llmResponse,
      signalBreakdown: context.signalBreakdown,
      liveHostTelemetry:
        context.metadata?.liveHostTelemetry ||
        (context.stepResults?.['execute_or_escalate'] as { liveHostTelemetry?: unknown })?.liveHostTelemetry,
    },
  });
  sseManager.scheduleCleanup(runId);

  return context;
}
