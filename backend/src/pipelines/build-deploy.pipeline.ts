/**
 * Workflow 5 — Build/Deploy Triage Pipeline (Stretch)
 * =====================================================
 * Classifies build/deploy errors into transient infra issues vs real code/config errors.
 * Steps: fetch_build → classify_error → run_guardrails → ccep_evaluate → execute_or_escalate
 *
 * AUTO_RESOLVE → Retries the build automatically (transient infra)
 * ESCALATE    → Alerts DevOps team (code/config error requiring human fix)
 */

import { Step, PipelineContext } from '../orchestrator/types.js';
import { GitHubMCPConnector } from '../mcp/github.connector.js';
import { SlackMCPConnector } from '../mcp/slack.connector.js';
import { generateDualLLMResponse } from '../llm/router.js';
import { screenTicketInput } from '../guardrails/pre-llm-screen.js';
import { getActionReversibilityWeight, computeTransienceScore } from '../ccep/signals.js';
import { prisma } from '../db/client.js';
import { logger } from '../utils/logger.js';
import { makeGuardrailStep } from './shared/guardrail-step.js';
import { makeCcepEvaluateStep } from './shared/ccep-step.js';
import { recordDecision } from './shared/record-decision.js';

const githubConnector = new GitHubMCPConnector();
const slackConnector = new SlackMCPConnector();

export const BUILD_DEPLOY_STEPS: Step[] = [
  {
    name: 'fetch_build',
    tool: 'github_mcp',
    action: 'get_build',
    maxRetries: 3,
    dependsOn: [],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const buildId = (ctx.metadata?.['buildId'] as string) || 'BUILD-501';
      const build = await githubConnector.getBuild(buildId);

      ctx.ticketTitle = `Build Failure: ${build.workflow} on ${build.branch} [${build.environment}]`;
      ctx.ticketDescription = `Error: ${build.errorMessage}. Type: ${build.errorType}. Duration: ${build.duration}s.`;
      ctx.metadata['build'] = build;
      ctx.metadata['errorType'] = build.errorType;
      ctx.stepResults['fetch_build'] = {
        ...build,
        log: `Fetched ${build.buildId} (${build.workflow} [${build.environment}], ${build.errorType}): ${build.errorMessage.slice(0, 90)}`,
      };

      return ctx;
    },
  },
  {
    name: 'fetch_build_history',
    tool: 'database',
    action: 'query_build_transience',
    maxRetries: 3,
    dependsOn: ['fetch_build'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const build = ctx.metadata['build'] as {
        workflow: string; branch: string; environment: string;
      };
      let transienceScore: number | null = null;
      try {
        await prisma.testRunHistory.create({
          data: {
            testName: `${build.workflow}:${build.environment}`,
            branch: build.branch,
            passed: false,
            kind: 'build',
          },
        });
        const raw = await computeTransienceScore(build.workflow, build.environment);
        // 0.5 means "unknown" (< 5 runs) — treat as no signal
        if (raw !== 0.5) transienceScore = raw;
      } catch (err) {
        logger.warn({ err }, '[BUILD_DEPLOY] Could not write TestRunHistory or compute transience; using LLM-only confidence');
      }

      ctx.metadata['transienceScore'] = transienceScore;
      ctx.stepResults['fetch_build_history'] = {
        workflow: build.workflow,
        environment: build.environment,
        transienceScore,
        log: transienceScore !== null
          ? `Historical transience for ${build.workflow} [${build.environment}]: ${(transienceScore * 100).toFixed(0)}%`
          : `Insufficient build history (<5 runs) for ${build.workflow}; classifying error type + LLM`,
      };
      return ctx;
    },
  },
  {
    name: 'classify_error',
    tool: 'llm_router',
    action: 'generate',
    maxRetries: 3,
    dependsOn: ['fetch_build'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const build = ctx.metadata['build'] as {
        buildId: string;
        errorType: string; errorMessage: string; workflow: string;
        branch: string; environment: string;
      };

      const screenedMeta = screenTicketInput(build.errorType, `${build.workflow} (${build.environment}/${build.branch})`);
      const screenedMsg = screenTicketInput(build.workflow, build.errorMessage);
      if (screenedMeta.wasRedacted || screenedMsg.wasRedacted) {
        ctx.metadata['preScreenRedacted'] = true;
      }

      const prompt = [
        `Build/Deploy failure in workflow: ${screenedMsg.title}`,
        `Environment/Branch: ${screenedMeta.description}`,
        `Error type hint: ${screenedMeta.title}`,
        `Error message: ${screenedMsg.description}`,
        `Classify: is this a transient infrastructure issue (safe to auto-retry) or a code/config error (needs human fix)?`,
        `Provide confidence score (0.0–1.0) that this is safe to AUTO_RESOLVE (retry).`,
      ].join('\n');

      const llmResult = await generateDualLLMResponse(prompt, `Build error: ${screenedMeta.title}`);

      ctx.llmResponse = llmResult.response;
      ctx.geminiConfidence = llmResult.geminiConfidence;
      ctx.groqConfidence = llmResult.groqConfidence;
      ctx.cosineSimilarity = llmResult.cosineSimilarity;
      ctx.modelConfidence = llmResult.modelConfidence;
      ctx.dualModelAgreed = llmResult.dualModelAgreed;
      ctx.metadata['rawLlmConfidence'] = llmResult.modelConfidence;
      ctx.metadata['isMockLLM'] = llmResult.isMock;
      ctx.stepResults['classify_error'] = {
        ...llmResult,
        log: `${llmResult.isMock ? 'Mock LLM' : 'Dual LLM'} error analysis: ${(llmResult.modelConfidence * 100).toFixed(0)}% safe-to-retry confidence`,
      };

      return ctx;
    },
  },
  makeGuardrailStep({ dependsOn: ['fetch_build_history', 'classify_error'] }),
  makeCcepEvaluateStep({
    dependsOn: ['run_guardrails'],
    signals: (ctx, policy) => {
      const build = ctx.metadata['build'] as { environment: string; errorType: string } | undefined;
      const rawConf = typeof ctx.metadata['rawLlmConfidence'] === 'number'
        ? (ctx.metadata['rawLlmConfidence'] as number)
        : ctx.modelConfidence;
      const transienceScore = (ctx.metadata['transienceScore'] as number | null | undefined) ?? null;

      let adjustedConfidence = rawConf;
      if (typeof ctx.metadata['rawLlmConfidence'] === 'number') {
        if (transienceScore !== null) {
          adjustedConfidence = Number((0.6 * rawConf + 0.4 * transienceScore).toFixed(4));
        } else if (build?.errorType !== undefined) {
          const isTransient = build.errorType === 'transient_infra';
          adjustedConfidence = isTransient
            ? Math.min(1.0, rawConf + 0.25)
            : Math.min(rawConf, 0.10);
        }
        ctx.modelConfidence = adjustedConfidence;
      }

      // Low adjusted confidence → LLM + history both say "persistent error" → higher error rate
      const likelyPersistent = (adjustedConfidence ?? 0.5) < 0.4;
      const priorErrorRate = likelyPersistent ? 0.55 : 0.30;
      const categoryName = likelyPersistent ? 'BUILD:persistent' : 'BUILD:transient';

      // Production deploys are high-reversibility risk
      const actionType = build?.environment === 'production' ? 'prod_deploy' : 'status_change';
      const actionReversibilityWeight = getActionReversibilityWeight(
        ctx.actionType || actionType,
        policy.reversibilityMap
      );

      return {
        confidence: adjustedConfidence,
        priorErrorRate,
        reversibility: actionReversibilityWeight,
        categoryName,
        categoryDescription: likelyPersistent
          ? 'Build/deploy persistent code or configuration errors'
          : 'Build/deploy transient infrastructure errors eligible for retry',
      };
    },
  }),
  {
    name: 'execute_or_escalate',
    tool: 'dispatcher',
    action: 'decide',
    maxRetries: 3,
    dependsOn: ['ccep_evaluate'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const build = ctx.metadata['build'] as { buildId: string; workflow: string; environment: string; errorType: string };
      const isAutoResolve = ctx.decision === 'AUTO_RESOLVE';

      if (isAutoResolve) {
        const retryResult = await githubConnector.retryBuild(build.buildId);
        const slackResult = await slackConnector.postMessage(
          '#deployments',
          `🔁 Transient build failure auto-retried for \`${build.workflow}\` [${build.environment}] (CCEP: ${ctx.ccepScore.toFixed(3)}, new build: ${retryResult.newBuildId})`
        );
        ctx.stepResults['execute_or_escalate'] = {
          action: 'BUILD_AUTO_RETRIED',
          retryResult,
          slackResult,
          log: `Transient error — retried ${build.workflow} (new build ${retryResult.newBuildId}) & posted to #deployments`,
        };
      } else {
        const severity = build.environment === 'production' ? 'CRITICAL' : 'HIGH';
        const slackResult = await slackConnector.postAlert(
          '#devops-alerts',
          severity,
          `🚨 Build/Deploy escalated — ${build.errorType} in \`${build.workflow}\` [${build.environment}] (CCEP: ${ctx.ccepScore.toFixed(3)} ≥ ${ctx.threshold}). Manual intervention required: ${ctx.ticketDescription}`
        );
        ctx.stepResults['execute_or_escalate'] = {
          action: 'BUILD_ESCALATED_TO_DEVOPS',
          slackResult,
          log: `Persistent ${build.errorType} in ${build.workflow} [${build.environment}] — escalated to #devops-alerts`,
        };
      }

      await recordDecision(ctx, { logTag: 'BUILD_DEPLOY' });

      return ctx;
    },
  },
];
