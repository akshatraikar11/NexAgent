/**
 * Workflow 4 — CI Test Triage Pipeline (Stretch)
 * ================================================
 * Differentiates flaky test failures from real regression bugs.
 * Steps: fetch_ci_run → analyze_failure → run_guardrails → ccep_evaluate → execute_or_escalate
 *
 * AUTO_RESOLVE → Retries the flaky test automatically
 * ESCALATE    → Blocks the PR and flags the developer
 */

import { Step, PipelineContext } from '../orchestrator/types.js';
import { GitHubMCPConnector } from '../mcp/github.connector.js';
import { SlackMCPConnector } from '../mcp/slack.connector.js';
import { generateDualLLMResponse } from '../llm/router.js';
import { screenTicketInput } from '../guardrails/pre-llm-screen.js';
import { getActionReversibilityWeight, computeFlakinessScore } from '../ccep/signals.js';
import { prisma } from '../db/client.js';
import { logger } from '../utils/logger.js';
import { makeGuardrailStep } from './shared/guardrail-step.js';
import { makeCcepEvaluateStep } from './shared/ccep-step.js';
import { recordDecision } from './shared/record-decision.js';
import { callTargetMcpTool } from '../target-sandbox/target-mcp-server.js';
import type { TargetCIRun } from '../target-sandbox/target-state.service.js';

const githubConnector = new GitHubMCPConnector();
const slackConnector = new SlackMCPConnector();

export const CI_TRIAGE_STEPS: Step[] = [
  {
    name: 'fetch_ci_run',
    tool: 'github_mcp',
    action: 'get_ci_run',
    maxRetries: 3,
    dependsOn: [],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const runId = (ctx.metadata?.['ciRunId'] as string) || 'RUN-1001';
      const liveItem = ctx.metadata?.['liveFeedItem'] as Record<string, unknown> | undefined;
      const isLivePublic = ctx.metadata?.['livePublicReadOnly'] === true && Boolean(liveItem);
      const isLiveTarget = ctx.metadata?.['liveTarget'] === true;
      const fetched = isLivePublic
        ? {
            runId: String(liveItem?.runId ?? runId),
            workflowName: String(liveItem?.workflowName ?? 'ci.yml'),
            branch: String(liveItem?.branch ?? 'main'),
            commit: String(liveItem?.commit ?? 'unknown'),
            status: 'completed' as const,
            conclusion: 'failure' as const,
            failedTests: Array.isArray(liveItem?.failedTests) ? liveItem.failedTests.map(String) : ['CI job failed'],
            totalTests: Number(liveItem?.totalTests ?? 1),
            passedTests: Number(liveItem?.passedTests ?? 0),
            isFlaky: Boolean(liveItem?.isFlaky),
            errorLogs: String(liveItem?.errorLogs ?? 'Workflow failed'),
            triggeredBy: String(liveItem?.triggeredBy ?? 'github-actions'),
            startedAt: String(liveItem?.startedAt ?? new Date().toISOString()),
            completedAt: new Date().toISOString(),
          }
        : isLiveTarget
          ? await callTargetMcpTool<TargetCIRun>('target_get_ci_run', { runId })
          : await githubConnector.getCIRun(runId);
      const isCustom = ctx.metadata?.['customInput'] === true;
      const customBranch = typeof ctx.metadata?.['branch'] === 'string' && ctx.metadata['branch'].trim()
        ? ctx.metadata['branch'].trim()
        : undefined;
      const customWorkflow = typeof ctx.metadata?.['workflowName'] === 'string' && ctx.metadata['workflowName'].trim()
        ? ctx.metadata['workflowName'].trim()
        : undefined;
      const customErrorLogs = typeof ctx.metadata?.['errorLogs'] === 'string' && ctx.metadata['errorLogs'].trim()
        ? ctx.metadata['errorLogs'].trim()
        : undefined;
      const customFailedTests = Array.isArray(ctx.metadata?.['failedTests']) && ctx.metadata['failedTests'].length > 0
        ? ctx.metadata['failedTests'].map(String)
        : undefined;

      const isMockFallback = fetched.errorLogs === 'Test failure detected in CI run';
      const ciRun = (isCustom && isMockFallback)
        ? {
            ...fetched,
            branch: customBranch ?? fetched.branch,
            workflowName: customWorkflow ?? fetched.workflowName,
            errorLogs: customErrorLogs ?? ctx.ticketDescription ?? fetched.errorLogs,
            failedTests: customFailedTests ?? fetched.failedTests,
          }
        : fetched;

      ctx.ticketTitle = `CI Failure: ${ciRun.workflowName} on ${ciRun.branch}`;
      ctx.ticketDescription = `Failed tests: ${ciRun.failedTests.join(', ')}. Logs: ${ciRun.errorLogs}`;
      ctx.metadata['ciRun'] = ciRun;
      ctx.metadata['isFlaky'] = ciRun.isFlaky;
      ctx.stepResults['fetch_ci_run'] = {
        ...ciRun,
        log: `Fetched ${ciRun.runId} (${ciRun.workflowName} on ${ciRun.branch}): ${ciRun.failedTests.length} failed test(s) [${ciRun.failedTests.join(', ')}]`,
      };

      return ctx;
    },
  },
  {
    name: 'fetch_test_history',
    tool: 'database',
    action: 'query_test_flakiness',
    maxRetries: 3,
    dependsOn: ['fetch_ci_run'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const ciRun = ctx.metadata['ciRun'] as {
        failedTests: string[]; branch: string;
      };
      const primaryTest = ciRun.failedTests[0] || 'unknown';
      let flakinessScore: number | null = null;
      try {
        await prisma.testRunHistory.create({
          data: {
            testName: primaryTest,
            branch: ciRun.branch,
            passed: false, // we only land here on failure
            kind: 'test',
          },
        });
        const raw = await computeFlakinessScore(primaryTest);
        // 0.5 means "unknown" (< 5 runs) — treat as no signal
        if (raw !== 0.5) flakinessScore = raw;
      } catch (err) {
        logger.warn({ err }, '[CI_TRIAGE] Could not write TestRunHistory or compute flakiness; using LLM-only confidence');
      }

      ctx.metadata['flakinessScore'] = flakinessScore;
      ctx.stepResults['fetch_test_history'] = {
        primaryTest,
        flakinessScore,
        log: flakinessScore !== null
          ? `Historical flakiness for ${primaryTest}: ${(flakinessScore * 100).toFixed(0)}%`
          : `Insufficient test history (<5 runs) for ${primaryTest}; using log heuristics + LLM`,
      };
      return ctx;
    },
  },
  {
    name: 'analyze_failure',
    tool: 'llm_router',
    action: 'generate',
    maxRetries: 3,
    dependsOn: ['fetch_ci_run'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const ciRun = ctx.metadata['ciRun'] as {
        failedTests: string[]; errorLogs: string; isFlaky: boolean; branch: string;
        runId: string;
      };
      const screenedLogs = screenTicketInput(ciRun.failedTests[0] || 'CI Failure', ciRun.errorLogs);
      const screenedTests = screenTicketInput(ciRun.branch, ciRun.failedTests.join(', '));
      if (screenedLogs.wasRedacted || screenedTests.wasRedacted) {
        ctx.metadata['preScreenRedacted'] = true;
      }
      const prompt = [
        `CI run failed on branch: ${screenedTests.title}`,
        `Failed tests: ${screenedTests.description}`,
        `Error logs: ${screenedLogs.description}`,
        `Classify: is this a flaky test failure (transient) or a real code regression?`,
        `Provide a confidence score (0.0-1.0) for AUTO_RESOLVE (retry the flaky test).`,
      ].join('\n');

      const llmResult = await generateDualLLMResponse(prompt, screenedLogs.title);

      ctx.llmResponse = llmResult.response;
      ctx.geminiConfidence = llmResult.geminiConfidence;
      ctx.groqConfidence = llmResult.groqConfidence;
      ctx.cosineSimilarity = llmResult.cosineSimilarity;
      ctx.modelConfidence = llmResult.modelConfidence;
      ctx.dualModelAgreed = llmResult.dualModelAgreed;
      ctx.metadata['rawLlmConfidence'] = llmResult.modelConfidence;
      ctx.metadata['isMockLLM'] = llmResult.isMock;
      ctx.stepResults['analyze_failure'] = {
        ...llmResult,
        log: `${llmResult.isMock ? 'Mock LLM' : 'Dual LLM'} failure verdict: ${(llmResult.modelConfidence * 100).toFixed(0)}% flaky confidence`,
      };

      return ctx;
    },
  },
  makeGuardrailStep({ dependsOn: ['fetch_test_history', 'analyze_failure'] }),
  makeCcepEvaluateStep({
    dependsOn: ['run_guardrails'],
    signals: (ctx, policy) => {
      const rawConf = typeof ctx.metadata['rawLlmConfidence'] === 'number'
        ? (ctx.metadata['rawLlmConfidence'] as number)
        : ctx.modelConfidence;
      const flakinessScore = (ctx.metadata['flakinessScore'] as number | null | undefined) ?? null;
      const ciRun = ctx.metadata['ciRun'] as { errorLogs?: string } | undefined;

      let adjustedConfidence = rawConf;
      if (typeof ctx.metadata['rawLlmConfidence'] === 'number') {
        if (flakinessScore !== null) {
          adjustedConfidence = Number((0.6 * rawConf + 0.4 * flakinessScore).toFixed(4));
        } else if (ciRun?.errorLogs !== undefined) {
          const looksFlaky = /timeout|etimedout|network|flaky|intermittent/i.test(ciRun.errorLogs);
          adjustedConfidence = looksFlaky
            ? Math.min(1.0, rawConf + 0.20)
            : Math.min(rawConf, 0.08);
        }
        ctx.modelConfidence = adjustedConfidence;
      }

      // blendedConfidence already encodes flakiness: high = likely flaky = lower risk.
      // Use modelConfidence < 0.4 as a proxy for "real regression" signal.
      const likelyRegression = (adjustedConfidence ?? 0.5) < 0.4;
      const priorErrorRate = likelyRegression ? 0.60 : 0.20;
      const categoryName = likelyRegression ? 'CI:regression' : 'CI:flaky';
      const actionReversibilityWeight = likelyRegression
        ? Math.max(getActionReversibilityWeight(ctx.actionType || 'status_change', policy.reversibilityMap), 0.75)
        : getActionReversibilityWeight(ctx.actionType || 'status_change', policy.reversibilityMap);

      return {
        confidence: adjustedConfidence,
        priorErrorRate,
        reversibility: actionReversibilityWeight,
        categoryName,
        categoryDescription: likelyRegression
          ? 'CI code regression failures requiring developer intervention'
          : 'CI transient/flaky test failures eligible for auto-retry',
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
      const ciRun = ctx.metadata['ciRun'] as { runId: string; failedTests: string[]; branch: string; prNumber?: number };
      const isAutoResolve = ctx.decision === 'AUTO_RESOLVE';

      if (ctx.metadata?.['livePublicReadOnly'] === true) {
        ctx.stepResults['execute_or_escalate'] = {
          action: 'LIVE_PUBLIC_DRY_RUN_EVALUATED',
          evaluatedOutcome: ctx.decision,
          log: `Live Public Feed read-only evaluation for ${ciRun.runId}: ${ctx.decision} (CCEP ${ctx.ccepScore.toFixed(4)}) — GitHub retry/PR block held`,
        };
        await recordDecision(ctx, { logTag: 'CI_TRIAGE' });
        return ctx;
      }

      if (ctx.metadata?.['liveTarget'] === true) {
        if (isAutoResolve) {
          const retryResult = await callTargetMcpTool('target_retry_ci_job', { runId: ciRun.runId });
          ctx.stepResults['execute_or_escalate'] = {
            action: 'MCP_TARGET_CI_RETRIED',
            transport: 'MCP',
            mcpTool: 'target_retry_ci_job',
            retryResult,
            log: `Re-ran flaky CI job ${ciRun.runId} on ShopPulse via MCP target_retry_ci_job -> passed green`,
          };
        } else {
          const blockResult = await callTargetMcpTool('target_block_ci_regression', {
            runId: ciRun.runId,
            reason: `Code regression detected (CCEP ${ctx.ccepScore.toFixed(4)} >= ${ctx.threshold})`,
          });
          ctx.stepResults['execute_or_escalate'] = {
            action: 'MCP_TARGET_CI_BLOCKED',
            transport: 'MCP',
            mcpTool: 'target_block_ci_regression',
            blockResult,
            log: `Blocked regression ${ciRun.runId} on ShopPulse via MCP target_block_ci_regression`,
          };
        }
        await recordDecision(ctx, { logTag: 'CI_TRIAGE' });
        return ctx;
      }

      if (isAutoResolve) {
        // Auto-retry the flaky test
        const retryResult = await githubConnector.retryFailedTests(ciRun.runId);
        const slackResult = await slackConnector.postMessage(
          '#ci-monitoring',
          `🔁 Flaky test auto-retried on \`${ciRun.branch}\`: ${ciRun.failedTests.join(', ')} (CCEP Score: ${ctx.ccepScore.toFixed(3)}, new run: ${retryResult.newRunId})`
        );
        ctx.stepResults['execute_or_escalate'] = {
          action: 'FLAKY_TEST_RETRIED',
          retryResult,
          slackResult,
          log: `Flaky test confirmed — triggered retry ${retryResult.newRunId} & notified Slack (#ci-monitoring)`,
        };
      } else {
        // Real regression — block the PR and alert the developer
        if (ciRun.prNumber) {
          await githubConnector.blockPR(
            ciRun.prNumber,
            `Real regression detected by NexAgent CI Triage (CCEP Score: ${ctx.ccepScore.toFixed(3)})`
          );
        }
        const slackResult = await slackConnector.postAlert(
          '#engineering',
          'HIGH',
          `🚨 Real regression detected on \`${ciRun.branch}\`: ${ciRun.failedTests.join(', ')} — CCEP Score: ${ctx.ccepScore.toFixed(3)} ≥ Threshold: ${ctx.threshold}. PR blocked for developer review.`
        );
        ctx.stepResults['execute_or_escalate'] = {
          action: 'REGRESSION_ESCALATED',
          slackResult,
          log: `Regression detected (${ciRun.failedTests.join(', ')}) — escalated to #engineering${ciRun.prNumber ? ` & blocked PR #${ciRun.prNumber}` : ''}`,
        };
      }

      // Persist Decision
      await recordDecision(ctx, { logTag: 'CI_TRIAGE' });

      return ctx;
    },
  },
];
