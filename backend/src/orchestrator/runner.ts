import { Step, PipelineContext } from './types.js';
import { RetryableError, FatalError } from './errors.js';
import { prisma, isDatabaseConnected } from '../db/client.js';
import { sseManager } from '../sse/manager.js';
import { logger } from '../utils/logger.js';
import { tracePipelineStep, traceCCEPDecision } from '../observability/langfuse.js';
import { DAGPlanner } from './dag.js';
import { getExecutionMode } from '../ccep/types.js';

export interface RunPipelineOptions {
  backoffBaseMs?: number; // Base delay for exponential backoff (default: 1000ms, set smaller in tests)
}

function mergeContext(target: PipelineContext, source: PipelineContext): void {
  Object.assign(target.stepResults, source.stepResults);
  Object.assign(target.metadata, source.metadata);

  if (source.kbMatches && source.kbMatches.length > 0) target.kbMatches = source.kbMatches;
  if (source.llmResponse !== undefined) target.llmResponse = source.llmResponse;
  if (source.geminiConfidence !== undefined) target.geminiConfidence = source.geminiConfidence;
  if (source.groqConfidence !== undefined) target.groqConfidence = source.groqConfidence;
  if (source.cosineSimilarity !== undefined) target.cosineSimilarity = source.cosineSimilarity;
  if (source.modelConfidence !== undefined) target.modelConfidence = source.modelConfidence;
  if (source.dualModelAgreed !== undefined) target.dualModelAgreed = source.dualModelAgreed;
  if (source.guardrailFlags !== undefined) target.guardrailFlags = source.guardrailFlags;
  if (source.guardrailFlagCount !== undefined) target.guardrailFlagCount = source.guardrailFlagCount;
  if (source.normalizedGuardrailScore !== undefined) target.normalizedGuardrailScore = source.normalizedGuardrailScore;
  if (source.historicalErrorRate !== undefined) target.historicalErrorRate = source.historicalErrorRate;
  if (source.actionReversibilityWeight !== undefined) target.actionReversibilityWeight = source.actionReversibilityWeight;
  if (source.ccepScore !== undefined) target.ccepScore = source.ccepScore;
  if (source.threshold !== undefined) target.threshold = source.threshold;
  if (source.decision && source.decision !== 'PENDING') target.decision = source.decision;
  if (source.signalBreakdown !== undefined) target.signalBreakdown = source.signalBreakdown;
  if (source.categoryId !== undefined) target.categoryId = source.categoryId;
  if (source.category !== undefined) target.category = source.category;
  if (source.externalTicketId !== undefined) target.externalTicketId = source.externalTicketId;
  if (source.ticketTitle !== undefined) target.ticketTitle = source.ticketTitle;
  if (source.ticketDescription !== undefined) target.ticketDescription = source.ticketDescription;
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
    const stepStart = Date.now();
    try {
      logger.info(`[ORCHESTRATOR] Executing step: ${step.name} (Attempt ${attempt}/${maxRetries + 1}) for runId: ${runId}`);
      tracePipelineStep({
        runId,
        stepName: step.name,
        tool: step.tool,
        action: step.action,
        status: attempt > 1 ? 'RETRYING' : 'STARTED',
        attempt,
      });

      if (step.name === 'execute_or_escalate' && getExecutionMode() === 'shadow') {
        logger.info(`[ORCHESTRATOR-SHADOW] Intercepted execute_or_escalate for runId: ${runId}; bypassing external side-effects in shadow mode.`);
        context.metadata['shadowMode'] = true;
        context.metadata['shadowOutcome'] = context.decision;
        context.stepResults['execute_or_escalate'] = {
          action: 'SHADOW_MODE_EVALUATED',
          shadowOutcome: context.decision,
          bypassedSideEffects: true,
        };
        if (dbConnected) {
          try {
            await prisma.decision.create({
              data: {
                ticketId: context.ticketId || null,
                pipelineRunId: runId,
                ccepScore: context.ccepScore ?? 0,
                threshold: context.threshold ?? 0.32,
                decision: context.decision,
                shadowOutcome: context.decision,
                modelConfidence: context.modelConfidence ?? 0,
                dualModelAgreed: context.dualModelAgreed ?? true,
                historicalErrorRate: context.historicalErrorRate ?? 0,
                guardrailFlagsCount: context.guardrailFlagCount ?? 0,
                normalizedGuardrailScore: context.normalizedGuardrailScore ?? 0,
                actionReversibilityWeight: context.actionReversibilityWeight ?? 0,
                signalBreakdown: context.signalBreakdown ? JSON.parse(JSON.stringify(context.signalBreakdown)) : {},
              },
            });
          } catch (e) {
            logger.warn({ err: e }, '[ORCHESTRATOR-SHADOW] Could not persist shadow decision to DB');
          }
        }
        stepCompleted = true;
      } else {
        context = await step.execute(context);
        stepCompleted = true;
      }

      tracePipelineStep({
        runId,
        stepName: step.name,
        tool: step.tool,
        action: step.action,
        status: 'COMPLETED',
        attempt,
        latencyMs: Date.now() - stepStart,
      });

      if (step.name === 'ccep_evaluate' && context.ccepScore !== undefined) {
        traceCCEPDecision({
          runId,
          ccepScore: context.ccepScore,
          threshold: context.threshold,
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
      tracePipelineStep({
        runId,
        stepName: step.name,
        tool: step.tool,
        action: step.action,
        status: 'FAILED',
        attempt,
        latencyMs: Date.now() - stepStart,
        error: errorMessage,
      });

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
        const results = await Promise.all(
          wave.map((step) => executeStep(step, context, runId, backoffBaseMs, dbConnected))
        );
        for (const res of results) {
          mergeContext(context, res);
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
      isMockLLM: (context.metadata?.['isMockLLM'] as boolean | undefined) ?? false,
      liveHostTelemetry:
        context.metadata?.liveHostTelemetry ||
        (context.stepResults?.['execute_or_escalate'] as { liveHostTelemetry?: unknown })?.liveHostTelemetry,
    },
  });

  return context;
}
