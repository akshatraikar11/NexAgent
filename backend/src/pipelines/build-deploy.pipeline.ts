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
import { assessCmdbBlastRadius } from '../ccep/cmdb.js';
import { prisma } from '../db/client.js';
import { logger } from '../utils/logger.js';
import { makeGuardrailStep } from './shared/guardrail-step.js';
import { makeCcepEvaluateStep } from './shared/ccep-step.js';
import { recordDecision } from './shared/record-decision.js';
import { callTargetMcpTool } from '../target-sandbox/target-mcp-server.js';
import type { TargetBuild } from '../target-sandbox/target-state.service.js';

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
      const liveItem = ctx.metadata?.['liveFeedItem'] as Record<string, unknown> | undefined;
      const isLiveTarget = ctx.metadata?.['liveTarget'] === true;
      const fetched = liveItem && typeof liveItem === 'object'
        ? {
            buildId: String(liveItem['buildId'] ?? buildId),
            workflow: String(liveItem['workflow'] ?? 'deploy.yml'),
            branch: String(liveItem['branch'] ?? 'main'),
            commit: String(liveItem['commit'] ?? 'unknown'),
            status: 'failure' as const,
            errorType: (String(liveItem['errorType'] ?? 'infra_flake') as 'infra_flake' | 'oom' | 'docker_build' | 'timeout' | 'config_error' | 'unknown'),
            errorMessage: String(liveItem['errorMessage'] ?? ctx.ticketDescription ?? 'Build failure'),
            duration: Number(liveItem['duration'] ?? 60),
            environment: (String(liveItem['environment'] ?? 'staging') as 'staging' | 'production'),
            triggeredBy: String(liveItem['triggeredBy'] ?? 'github-actions'),
            startedAt: String(liveItem['startedAt'] ?? new Date().toISOString()),
          }
        : isLiveTarget
          ? await callTargetMcpTool<TargetBuild>('target_get_build', { buildId })
          : await githubConnector.getBuild(buildId);
      const isCustom = ctx.metadata?.['customInput'] === true;
      const customWorkflow = typeof ctx.metadata?.['workflow'] === 'string' && ctx.metadata['workflow'].trim()
        ? ctx.metadata['workflow'].trim()
        : undefined;
      const customEnv = typeof ctx.metadata?.['environment'] === 'string' && ctx.metadata['environment'].trim()
        ? ctx.metadata['environment'].trim()
        : undefined;
      const customErrorType = typeof ctx.metadata?.['errorType'] === 'string'
        ? (ctx.metadata['errorType'] as typeof fetched.errorType)
        : undefined;
      const customErrorMessage = typeof ctx.metadata?.['errorMessage'] === 'string' && ctx.metadata['errorMessage'].trim()
        ? ctx.metadata['errorMessage'].trim()
        : undefined;

      const isMockFallback = fetched.errorMessage === 'Build failed due to infrastructure error';
      const build = (isCustom && isMockFallback)
        ? {
            ...fetched,
            workflow: customWorkflow ?? fetched.workflow,
            environment: customEnv ?? fetched.environment,
            errorType: customErrorType ?? fetched.errorType,
            errorMessage: customErrorMessage ?? ctx.ticketDescription ?? fetched.errorMessage,
          }
        : fetched;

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
      const cmdbImpact = assessCmdbBlastRadius(
        `${build.workflow} ${build.environment} ${build.errorMessage}`,
        'BUILD_DEPLOY'
      );
      ctx.metadata['cmdbImpact'] = cmdbImpact;
      ctx.stepResults['classify_error'] = {
        ...llmResult,
        cmdbImpact,
        log: `${llmResult.isMock ? 'Mock LLM' : 'Dual LLM'} error analysis: ${(llmResult.modelConfidence * 100).toFixed(0)}% safe-to-retry confidence · CMDB ${cmdbImpact.tier} (${cmdbImpact.downstreamServices.length} downstream)`,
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

      // Production deploys and high-tier CMDB services carry high reversibility risk
      const actionType = build?.environment === 'production' ? 'prod_deploy' : 'status_change';
      let actionReversibilityWeight = getActionReversibilityWeight(
        ctx.actionType || actionType,
        policy.reversibilityMap
      );
      const cmdbImpact = ctx.metadata['cmdbImpact'] as { matchedNode?: unknown; reversibilityFloor?: number } | undefined;
      if (build?.environment === 'production' && cmdbImpact?.matchedNode && typeof cmdbImpact.reversibilityFloor === 'number' && ctx.metadata?.['liveTarget'] !== true) {
        actionReversibilityWeight = Math.max(actionReversibilityWeight, cmdbImpact.reversibilityFloor);
      }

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

      if (ctx.metadata?.['livePublicReadOnly'] === true) {
        ctx.stepResults['execute_or_escalate'] = {
          action: 'LIVE_PUBLIC_DRY_RUN_EVALUATED',
          evaluatedOutcome: ctx.decision,
          log: `Live Public Feed read-only evaluation for ${build.buildId} (${build.workflow} [${build.environment}]): ${ctx.decision} (CCEP ${ctx.ccepScore.toFixed(4)}) — external retry/Slack writes held`,
        };
      } else if (ctx.metadata?.['liveTarget'] === true) {
        if (isAutoResolve) {
          const retryResult = await callTargetMcpTool('target_retry_deploy_build', { buildId: build.buildId });
          ctx.stepResults['execute_or_escalate'] = {
            action: 'MCP_TARGET_BUILD_RETRIED',
            transport: 'MCP',
            mcpTool: 'target_retry_deploy_build',
            retryResult,
            log: `Re-ran transient build ${build.buildId} on ShopPulse via MCP target_retry_deploy_build -> release healthy`,
          };
        } else {
          const escalationResult = await callTargetMcpTool('target_escalate_build', {
            buildId: build.buildId,
            reason: `Build blocked (${build.errorType}, CCEP ${ctx.ccepScore.toFixed(4)} >= ${ctx.threshold})`,
          });
          ctx.stepResults['execute_or_escalate'] = {
            action: 'MCP_TARGET_BUILD_ESCALATED',
            transport: 'MCP',
            mcpTool: 'target_escalate_build',
            escalationResult,
            log: `Held broken build ${build.buildId} [${build.environment}] via MCP target_escalate_build`,
          };
        }
      } else if (isAutoResolve) {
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
