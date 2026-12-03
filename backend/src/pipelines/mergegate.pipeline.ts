/**
 * Workflow 6 — MergeGate PR Review Pipeline (Stretch)
 * =====================================================
 * Scans PR diff & CI status; auto-merges trivial low-risk PRs, escalates high-risk diffs.
 * Steps: fetch_pr → assess_risk → run_guardrails → ccep_evaluate → execute_or_escalate
 *
 * AUTO_RESOLVE → Auto-merges the PR (low risk, CI green, small diff)
 * ESCALATE    → Requests senior dev review (high risk, large diff, sensitive modules)
 */

import { Step, PipelineContext } from '../orchestrator/types.js';
import type { ActivePolicy } from '../ccep/policy.js';
import { GitHubMCPConnector, GitHubMergeConflictError } from '../mcp/github.connector.js';
import { SlackMCPConnector } from '../mcp/slack.connector.js';
import { generateDualLLMResponse } from '../llm/router.js';
import { scanGuardrails } from '../guardrails/scanner.js';
import { getActionReversibilityWeight } from '../ccep/signals.js';
import { logger } from '../utils/logger.js';
import { screenTicketInput } from '../guardrails/pre-llm-screen.js';
import { getMergegateMode, getProtectedBranches } from '../ccep/constants.js';
import { makeGuardrailStep } from './shared/guardrail-step.js';
import { makeCcepEvaluateStep } from './shared/ccep-step.js';
import { recordDecision } from './shared/record-decision.js';
import { callTargetMcpTool } from '../target-sandbox/target-mcp-server.js';
import type { TargetPR } from '../target-sandbox/target-state.service.js';

const githubConnector = new GitHubMCPConnector();
const slackConnector = new SlackMCPConnector();

// Modules that always trigger escalation regardless of CCEP score
const HIGH_RISK_MODULES = ['payments/', 'billing/', 'auth/', 'security/', 'api/checkout', 'crypto/'];

/** ponytail: priority scoring uses stdlib toLowerCase/startsWith; upgrade to full parsed regex only if 50+ PRs queue simultaneously. */
export function calculatePRPriority(pr: {
  branch?: string;
  author?: string;
  createdAt?: string;
  labels?: string[];
}): number {
  let score = 0;
  const b = (pr.branch ?? '').toLowerCase();
  if (b.includes('hotfix') || b.includes('urgent') || b.startsWith('fix/')) score += 50;
  if (pr.author === 'senior-dev' || pr.author === 'cto') score += 30;
  if (pr.labels?.some((l) => l.toLowerCase().includes('urgent') || l.toLowerCase().includes('priority'))) {
    score += 100;
  }
  if (pr.createdAt) {
    const ageMs = Date.now() - new Date(pr.createdAt).getTime();
    const ageHours = ageMs / (1000 * 60 * 60);
    if (ageHours < 2) score += 20;
    else if (ageHours > 72) score -= 10;
  }
  return score;
}

/**
 * Explicit, checkable preconditions for auto-merging a PR.
 *
 * These are necessary conditions — a PR that fails any of them escalates
 * unconditionally and the numeric CCEP gate is never consulted. The numeric
 * gate is a *second, independent* condition that runs only after all of these
 * pass (see MERGEGATE_THRESHOLD).
 *
 * Live mode (`MOCK_MODE` not true) also protects `main` and `master`.
 * Override the entire list with MERGEGATE_PROTECTED_BRANCHES.
 */
export const MERGEGATE_PRECONDITIONS = {
  maxFilesChanged: 20,
  maxChangedLines: 500,
  get protectedBranches(): string[] {
    return getProtectedBranches();
  },
};

export interface MergePreconditions {
  requiredChecksGreen: boolean;
  zeroGuardrailFlags: boolean;
  boundedDiffSize: boolean;
  targetBranchUnprotected: boolean;
  inputPassedPreLlmScreen: boolean;
  allPassed: boolean;
  failures: string[];
  effectiveGuardrailFlagCount: number;
}

export interface MergeFreshnessCheck {
  ok: boolean;
  reason?: string;
}

function isMergeConflictError(err: unknown): boolean {
  if (err instanceof GitHubMergeConflictError) return true;
  if (typeof err === 'object' && err !== null && (err as { status?: number }).status === 409) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\b409\b|head.*sha.*(changed|mismatch)|head branch was modified/i.test(msg);
}

/**
 * Fail-closed TOCTOU check before a real (non-mock) merge.
 * Head SHA must still equal the SHA that was evaluated, and required checks must still be green.
 */
export function verifyMergeFreshness(
  evaluated: { headSha?: string; ciStatus?: string },
  fresh: { headSha?: string; ciStatus?: string }
): MergeFreshnessCheck {
  if (!evaluated.headSha || !fresh.headSha) {
    return { ok: false, reason: 'missing head SHA for merge freshness check' };
  }
  if (evaluated.headSha !== fresh.headSha) {
    return {
      ok: false,
      reason: `head SHA changed since evaluation (${evaluated.headSha.slice(0, 12)} → ${fresh.headSha.slice(0, 12)})`,
    };
  }
  if (fresh.ciStatus !== 'success') {
    return { ok: false, reason: `required checks no longer green (ciStatus=${fresh.ciStatus ?? 'unknown'})` };
  }
  return { ok: true };
}

/**
 * Evaluate the four explicit merge preconditions against the pipeline context.
 * Pure function of the context — no I/O — so it is directly unit-testable.
 */
export function evaluateMergePreconditions(
  ctx: PipelineContext,
  policy?: ActivePolicy
): MergePreconditions {
  const pr = ctx.metadata['pr'] as {
    prNumber: number; filesChanged: number; additions: number; deletions: number;
    ciStatus: string; baseBranch: string;
  } | undefined;

  const touchesHighRisk = ctx.metadata['touchesHighRisk'] as boolean | undefined;
  const diffScan = ctx.metadata['diffGuardrailScan'] as { flagCount?: number } | undefined;
  const injectionDetected = Boolean(ctx.metadata['injectionDetected'] || ctx.metadata['preScreenRedacted']);

  // run_guardrails overwrites ctx.guardrailFlagCount, so re-add the diff scan's
  // flags from metadata. High-risk modules carry a forced floor of 2 flags — the
  // same floor ccep_evaluate applies — so they can never satisfy this precondition.
  const effectiveGuardrailFlagCount =
    (ctx.guardrailFlagCount ?? 0) + (diffScan?.flagCount ?? 0) + (touchesHighRisk ? 2 : 0);

  const changedLines = (pr?.additions ?? 0) + (pr?.deletions ?? 0);
  const requiredChecksGreen = pr?.ciStatus === 'success';
  const zeroGuardrailFlags = effectiveGuardrailFlagCount === 0;
  const boundedDiffSize =
    (pr?.filesChanged ?? Number.POSITIVE_INFINITY) <= MERGEGATE_PRECONDITIONS.maxFilesChanged &&
    changedLines <= MERGEGATE_PRECONDITIONS.maxChangedLines;

  const baseBranch = (pr?.baseBranch ?? '').toLowerCase();
  const targetBranchUnprotected =
    baseBranch.length > 0 &&
    !MERGEGATE_PRECONDITIONS.protectedBranches.some(
      (b) => baseBranch === b || baseBranch.startsWith(`${b}/`) || baseBranch.startsWith(`${b}-`)
    );

  const inputPassedPreLlmScreen = !injectionDetected;

  const failures: string[] = [];
  if (!requiredChecksGreen) failures.push(`required checks not green (ciStatus=${pr?.ciStatus ?? 'unknown'})`);
  if (!zeroGuardrailFlags) failures.push(`${effectiveGuardrailFlagCount} guardrail flag(s) present`);
  if (!boundedDiffSize) failures.push(`diff out of bounds (${pr?.filesChanged ?? '?'} files, ${changedLines} lines)`);
  if (!targetBranchUnprotected) failures.push(`target branch '${pr?.baseBranch ?? '?'}' is protected`);
  if (!inputPassedPreLlmScreen) failures.push('PR title/body failed pre-llm-screen (prompt injection)');
  if (ctx.metadata['hasMergeConflict'] === true) failures.push('unresolved merge conflict markers detected');

  return {
    requiredChecksGreen,
    zeroGuardrailFlags,
    boundedDiffSize,
    targetBranchUnprotected,
    inputPassedPreLlmScreen,
    allPassed: failures.length === 0,
    failures,
    effectiveGuardrailFlagCount,
  };
}

export const MERGEGATE_STEPS: Step[] = [
  {
    name: 'fetch_pr',
    tool: 'github_mcp',
    action: 'get_pull_request',
    maxRetries: 3,
    dependsOn: [],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const prIdentifier = (ctx.metadata?.['prNumber'] as string) || 'PR-42';
      const liveItem = ctx.metadata?.['liveFeedItem'] as Record<string, unknown> | undefined;
      const isLiveTarget = ctx.metadata?.['liveTarget'] === true;
      const numericPr = Number(String(prIdentifier).replace(/^PR-/i, '')) || undefined;
      const pr = liveItem && typeof liveItem === 'object'
        ? {
            prNumber: Number(liveItem['prNumber'] ?? 1),
            title: String(liveItem['title'] ?? ctx.ticketTitle ?? 'Live Public PR'),
            author: String(liveItem['author'] ?? 'contributor'),
            branch: String(liveItem['branch'] ?? 'feature'),
            baseBranch: String(liveItem['baseBranch'] ?? 'main'),
            filesChanged: Number(liveItem['filesChanged'] ?? 1),
            additions: Number(liveItem['additions'] ?? 0),
            deletions: Number(liveItem['deletions'] ?? 0),
            reviewsRequired: Number(liveItem['reviewsRequired'] ?? 1),
            ciStatus: (String(liveItem['ciStatus'] ?? 'success') as 'success' | 'failure' | 'pending'),
            riskLevel: (String(liveItem['riskLevel'] ?? 'low') as 'low' | 'medium' | 'high'),
            touchedModules: Array.isArray(liveItem['touchedModules'])
              ? (liveItem['touchedModules'] as unknown[]).map((m) => String(m))
              : [],
            description: String(liveItem['description'] ?? ctx.ticketDescription ?? ''),
            headSha: typeof liveItem['headSha'] === 'string' ? liveItem['headSha'] : undefined,
          }
        : isLiveTarget
          ? await callTargetMcpTool<TargetPR>('target_get_pr', numericPr ? { prNumber: numericPr } : {})
          : await githubConnector.getPR(prIdentifier);

      if ((pr as { hasMergeConflict?: boolean }).hasMergeConflict) {
        ctx.metadata['hasMergeConflict'] = true;
      }

      const screened = screenTicketInput(pr.title, pr.description);
      if (screened.wasRedacted) {
        logger.warn(`[MERGEGATE] Pre-LLM screen blocked untrusted PR #${pr.prNumber} title/body`);
        ctx.metadata['preScreenRedacted'] = true;
        ctx.metadata['injectionDetected'] = true;
      }

      const priority = calculatePRPriority({ branch: pr.branch, author: pr.author, createdAt: (pr as { createdAt?: string }).createdAt });
      ctx.metadata['prPriority'] = priority;

      ctx.ticketTitle = `PR #${pr.prNumber}: ${screened.title}`;
      ctx.ticketDescription = [
        `Author: ${pr.author}`,
        `Branch: ${pr.branch} → ${pr.baseBranch}`,
        `Files changed: ${pr.filesChanged} (+${pr.additions} -${pr.deletions})`,
        `CI Status: ${pr.ciStatus}`,
        `Risk: ${pr.riskLevel}`,
        `Priority: ${priority}`,
        `Modules: ${pr.touchedModules.join(', ')}`,
        `Description: ${screened.description}`,
      ].join(' | ');
      ctx.metadata['pr'] = { ...pr, title: screened.title, description: screened.description };
      ctx.metadata['evaluatedHeadSha'] = pr.headSha;

      // Check if any touched module is in the high-risk list
      const touchesHighRisk = pr.touchedModules.some((mod) =>
        HIGH_RISK_MODULES.some((risky) => mod.startsWith(risky))
      );
      ctx.metadata['touchesHighRisk'] = touchesHighRisk;
      ctx.stepResults['fetch_pr'] = {
        ...pr,
        touchesHighRisk,
        priority,
        log: `Fetched PR #${pr.prNumber}: "${screened.title}" (${pr.filesChanged} files, +${pr.additions}/-${pr.deletions}, CI: ${pr.ciStatus}${touchesHighRisk ? ', HIGH-RISK MODULE' : ''}, priority: ${priority})`,
      };

      return ctx;
    },
  },
  {
    name: 'fetch_diff',
    tool: 'github_mcp',
    action: 'get_diff_and_scan',
    maxRetries: 3,
    dependsOn: [],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const prIdentifier = (ctx.metadata?.['prNumber'] as string) || 'PR-42';
      let diffGuardrailFlagCount = 0;
      let diffScan: { flagCount?: number; flags?: Array<{ category: string; patternName: string }>; normalizedScore?: number } = {
        flagCount: 0,
        flags: [],
        normalizedScore: 0,
      };
      let diffPreview = '';
      const liveItem = ctx.metadata?.['liveFeedItem'] as Record<string, unknown> | undefined;
      const isLiveTarget = ctx.metadata?.['liveTarget'] === true;
      const numericPr = Number(String(prIdentifier).replace(/^PR-/i, '')) || undefined;
      try {
        let diff: string;
        if (liveItem && typeof liveItem === 'object' && typeof liveItem['diffPreview'] === 'string') {
          diff = liveItem['diffPreview'];
        } else if (isLiveTarget) {
          const targetPr = await callTargetMcpTool<TargetPR>('target_get_pr', numericPr ? { prNumber: numericPr } : {});
          diff = targetPr.diffPreview || '';
          if (targetPr.hasMergeConflict) ctx.metadata['hasMergeConflict'] = true;
        } else {
          diff = await githubConnector.getDiff(prIdentifier);
        }
        diffPreview = diff.slice(0, 1500);
        const addedLines = diff
          .split('\n')
          .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
          .map((line) => line.slice(1))
          .join('\n');
        const scanTarget = addedLines.trim().length > 0 ? addedLines : diff;
        const scan = scanGuardrails(scanTarget, { profile: 'diff' });
        diffGuardrailFlagCount = scan.flagCount;
        diffScan = scan;
        if (diffGuardrailFlagCount > 0) {
          logger.warn(
            `[MERGEGATE] diff guardrail scan found ${diffGuardrailFlagCount} flag(s) in PR #${prIdentifier}: ` +
              scan.flags.map((f) => `${f.category}:${f.patternName}`).join(', ')
          );
        }
      } catch (err) {
        logger.warn({ err }, '[MERGEGATE] getDiff failed, continuing without diff scan');
      }

      ctx.metadata['diffGuardrailScan'] = diffScan;
      ctx.metadata['diffGuardrailFlagCount'] = diffGuardrailFlagCount;
      ctx.stepResults['fetch_diff'] = {
        flagCount: diffGuardrailFlagCount,
        flags: diffScan.flags ?? [],
        diffPreview,
        log: diffGuardrailFlagCount > 0
          ? `Diff scan flagged ${diffGuardrailFlagCount} pattern(s): ${(diffScan.flags ?? []).map((f) => f.patternName).join(', ')}`
          : 'Diff scan clean (0 secret/security flags in added lines)',
      };
      return ctx;
    },
  },
  {
    name: 'assess_risk',
    tool: 'llm_router',
    action: 'generate',
    maxRetries: 3,
    dependsOn: ['fetch_pr', 'fetch_diff'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const pr = ctx.metadata['pr'] as {
        prNumber: number;
        title: string; filesChanged: number; additions: number; deletions: number;
        ciStatus: string; riskLevel: string; touchedModules: string[]; description: string;
      };
      const touchesHighRisk = ctx.metadata['touchesHighRisk'] as boolean;
      const injectionDetected = Boolean(ctx.metadata['injectionDetected']);

      // Untrusted title/body must never reach the LLM.
      if (injectionDetected) {
        ctx.llmResponse = 'ESCALATE: PR title/body failed pre-llm-screen (prompt injection).';
        ctx.modelConfidence = 0.05;
        ctx.geminiConfidence = 0;
        ctx.groqConfidence = 0;
        ctx.cosineSimilarity = 1;
        ctx.dualModelAgreed = true;
        ctx.stepResults['assess_risk'] = {
          skippedLlm: true,
          reason: 'pre-llm-screen',
          touchesHighRisk,
          log: 'Pre-LLM screen blocked prompt injection in PR text — escalating directly',
        };
        return ctx;
      }

      const diffGuardrailFlagCount = Number(ctx.metadata['diffGuardrailFlagCount'] ?? 0);

      // Fold diff flags into ctx so ccep_evaluate can see them
      ctx.guardrailFlagCount = (ctx.guardrailFlagCount ?? 0) + diffGuardrailFlagCount;

      const prompt = [
        `Pull Request: ${pr.title}`,
        `Diff size: ${pr.filesChanged} files, +${pr.additions}/-${pr.deletions} lines`,
        `CI Status: ${pr.ciStatus}`,
        `Risk level: ${pr.riskLevel}`,
        `Touches high-risk modules: ${touchesHighRisk}`,
        `Modules changed: ${pr.touchedModules.join(', ')}`,
        `Description: ${pr.description}`,
        `Diff guardrail flags: ${diffGuardrailFlagCount}`,
        `Assess: is this PR safe to auto-merge without senior review?`,
        `Score (0.0–1.0): confidence this is AUTO_RESOLVE (safe to merge).`,
      ].join('\n');

      const llmResult = await generateDualLLMResponse(prompt, `PR risk: ${pr.riskLevel}`);

      // Hard-reduce confidence for high-risk modules — always escalate
      let adjustedConfidence = llmResult.modelConfidence;
      if (touchesHighRisk) {
        adjustedConfidence = Math.min(adjustedConfidence, 0.20);
      }
      // Also reduce for large diffs
      if (pr.filesChanged > 20 || pr.additions > 500) {
        adjustedConfidence = Math.min(adjustedConfidence, 0.35);
      }
      // Boost for CI failure — always escalate failed CI
      if (pr.ciStatus !== 'success') {
        adjustedConfidence = Math.min(adjustedConfidence, 0.10);
      }
      // Any diff guardrail hit forces escalation
      if (diffGuardrailFlagCount > 0) {
        adjustedConfidence = Math.min(adjustedConfidence, 0.10);
      }

      ctx.llmResponse = llmResult.response;
      ctx.geminiConfidence = llmResult.geminiConfidence;
      ctx.groqConfidence = llmResult.groqConfidence;
      ctx.cosineSimilarity = llmResult.cosineSimilarity;
      ctx.modelConfidence = adjustedConfidence;
      ctx.dualModelAgreed = llmResult.dualModelAgreed;
      ctx.metadata['isMockLLM'] = llmResult.isMock;
      ctx.stepResults['assess_risk'] = {
        ...llmResult,
        adjustedConfidence,
        touchesHighRisk,
        diffGuardrailFlagCount,
        log: `${llmResult.isMock ? 'Mock LLM' : 'Dual LLM'} risk assessment: ${(adjustedConfidence * 100).toFixed(0)}% safe-to-merge confidence`,
      };

      return ctx;
    },
  },
  makeGuardrailStep({ dependsOn: ['assess_risk'] }),
  makeCcepEvaluateStep({
    dependsOn: ['run_guardrails'],
    signals: (ctx, policy) => {
      const touchesHighRisk = ctx.metadata['touchesHighRisk'] as boolean;
      const preconditions = evaluateMergePreconditions(ctx, policy);
      ctx.metadata['mergePreconditions'] = preconditions;

      const actionReversibilityWeight = getActionReversibilityWeight(
        ctx.actionType || 'auto_merge_pr',
        policy.reversibilityMap
      );
      const priorErrorRate = touchesHighRisk ? 0.45 : 0.25;
      const categoryName = touchesHighRisk ? 'MERGEGATE:high_risk' : 'MERGEGATE:routine';
      const diffScan = ctx.metadata['diffGuardrailScan'] as { flags?: Array<{ category: string; patternName: string }> } | undefined;
      if (diffScan?.flags && diffScan.flags.length > 0) {
        const diffFlagLabels = diffScan.flags.map((f) => `DIFF:${f.category}:${f.patternName}`);
        ctx.guardrailFlags = Array.from(new Set([...(ctx.guardrailFlags || []), ...diffFlagLabels]));
      }
      const totalFlags = (ctx.guardrailFlagCount ?? 0) + Number(ctx.metadata['diffGuardrailFlagCount'] ?? 0);
      const guardrailFlagCount = touchesHighRisk
        ? Math.max(totalFlags, 2)
        : totalFlags;

      return {
        confidence: ctx.modelConfidence,
        priorErrorRate,
        reversibility: actionReversibilityWeight,
        categoryName,
        categoryDescription: touchesHighRisk
          ? 'MergeGate PRs touching high-risk modules or failing preconditions'
          : 'MergeGate routine low-risk pull requests',
        guardrailFlagCount,
      };
    },
    postEvaluate: (ctx, scoreResult) => {
      const preconditions = ctx.metadata['mergePreconditions'] as MergePreconditions;
      const decision = preconditions.allPassed ? scoreResult.decision : 'ESCALATE';
      if (!preconditions.allPassed) {
        logger.info(
          `[MERGEGATE] PR preconditions failed → ESCALATE unconditionally: ${preconditions.failures.join('; ')}`
        );
      }
      return {
        decision,
        extraStepResult: {
          numericDecision: scoreResult.decision,
          preconditions,
        },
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
      const pr = ctx.metadata['pr'] as {
        prNumber: number; title: string; author: string; branch: string; headSha?: string; ciStatus?: string;
      };
      const mode = getMergegateMode();
      let isAutoResolve = ctx.decision === 'AUTO_RESOLVE';
      let wouldAutoMerge = isAutoResolve;
      const isRealMerge = process.env.MOCK_MODE !== 'true' && mode === 'auto';
      const evaluatedSha = (ctx.metadata['evaluatedHeadSha'] as string | undefined) ?? pr.headSha;
      const isLivePublicReadOnly = ctx.metadata?.['livePublicReadOnly'] === true;
      const isLiveTarget = ctx.metadata?.['liveTarget'] === true;

      if (!isLivePublicReadOnly && !isLiveTarget && isAutoResolve && isRealMerge) {
        const fresh = await githubConnector.getPR(pr.prNumber);
        const freshness = verifyMergeFreshness(
          { headSha: evaluatedSha, ciStatus: pr.ciStatus },
          { headSha: fresh.headSha, ciStatus: fresh.ciStatus }
        );
        ctx.metadata['mergeFreshness'] = freshness;
        if (!freshness.ok) {
          logger.info(`[MERGEGATE] PR #${pr.prNumber} stale (${freshness.reason}) — attempting auto-rebase`);
          const rebaseResult = await githubConnector.rebasePR(pr.prNumber);
          ctx.metadata['rebaseAttempted'] = true;
          ctx.metadata['rebaseResult'] = rebaseResult;
          if (rebaseResult.success) {
            logger.info(`[MERGEGATE] Auto-rebased PR #${pr.prNumber} successfully (new sha: ${rebaseResult.newHeadSha?.slice(0, 12)})`);
            const rebasedPR = await githubConnector.getPR(pr.prNumber);
            const rebasedFreshness = verifyMergeFreshness(
              { headSha: rebaseResult.newHeadSha, ciStatus: 'success' },
              { headSha: rebasedPR.headSha, ciStatus: rebasedPR.ciStatus }
            );
            ctx.metadata['mergeFreshness'] = rebasedFreshness;
            if (rebasedFreshness.ok) {
              logger.info(`[MERGEGATE] PR #${pr.prNumber} now fresh after rebase — continuing with merge`);
            } else {
              logger.warn(`[MERGEGATE] PR #${pr.prNumber} rebase succeeded but CI not green yet — escalating`);
              ctx.decision = 'ESCALATE';
              isAutoResolve = false;
              wouldAutoMerge = false;
            }
          } else {
            logger.warn(`[MERGEGATE] Auto-rebase failed for PR #${pr.prNumber}: ${rebaseResult.error} — escalating`);
            ctx.decision = 'ESCALATE';
            isAutoResolve = false;
            wouldAutoMerge = false;
          }
        }
      }

      if (isLivePublicReadOnly) {
        ctx.metadata['wouldAutoMerge'] = isAutoResolve;
        ctx.stepResults['execute_or_escalate'] = {
          action: 'LIVE_PUBLIC_DRY_RUN_EVALUATED',
          evaluatedOutcome: ctx.decision,
          wouldAutoMerge: isAutoResolve,
          mergegateMode: mode,
          log: `Live Public Feed read-only evaluation for PR #${pr.prNumber}: ${ctx.decision} (CCEP ${ctx.ccepScore.toFixed(4)}) — GitHub merge/comment/review writes held`,
        };
      } else if (isLiveTarget) {
        if (isAutoResolve) {
          const mergeResult = await callTargetMcpTool('target_merge_pr', { prNumber: pr.prNumber });
          const healthCheck = await callTargetMcpTool('target_get_site_health', {});
          wouldAutoMerge = false;
          ctx.metadata['wouldAutoMerge'] = false;
          ctx.stepResults['execute_or_escalate'] = {
            action: 'MCP_TARGET_PR_MERGED',
            transport: 'MCP',
            mcpTool: 'target_merge_pr',
            mergeResult,
            healthCheck,
            mergegateMode: mode,
            log: `Merged PR #${pr.prNumber} cleanly on ShopPulse via MCP target_merge_pr & bumped live release`,
          };
        } else {
          const pre = ctx.metadata['mergePreconditions'] as MergePreconditions | undefined;
          const reason = pre && !pre.allPassed
            ? `preconditions failed: ${pre.failures.join('; ')}`
            : `score ${ctx.ccepScore.toFixed(3)} >= numeric gate ${ctx.threshold}`;
          const blockResult = await callTargetMcpTool('target_block_pr_conflict', {
            prNumber: pr.prNumber,
            reason,
            reviewers: ['senior-dev-team'],
          });
          wouldAutoMerge = false;
          ctx.metadata['wouldAutoMerge'] = false;
          ctx.stepResults['execute_or_escalate'] = {
            action: 'MCP_TARGET_PR_BLOCKED',
            transport: 'MCP',
            mcpTool: 'target_block_pr_conflict',
            blockResult,
            escalationReason: reason,
            mergegateMode: mode,
            log: `Blocked PR #${pr.prNumber} on ShopPulse via MCP target_block_pr_conflict (${reason})`,
          };
        }
      } else if (isAutoResolve && mode === 'recommend') {
        const breakdown = ctx.signalBreakdown || {};
        const comment = [
          `NexAgent MergeGate recommendation (mode=recommend — no merge performed).`,
          `Would auto-merge: yes`,
          `CCEP score: ${ctx.ccepScore.toFixed(4)} (threshold ${ctx.threshold})`,
          `Signal breakdown: ${JSON.stringify(breakdown)}`,
        ].join('\n');
        const commentResult = await githubConnector.commentOnPR(pr.prNumber, comment);
        const slackResult = await slackConnector.postMessage(
          '#engineering',
          `💡 PR #${pr.prNumber} would auto-merge (recommend mode). CCEP ${ctx.ccepScore.toFixed(3)}. Breakdown: ${JSON.stringify(breakdown)}`
        );
        ctx.metadata['wouldAutoMerge'] = true;
        ctx.stepResults['execute_or_escalate'] = {
          action: 'PR_MERGE_RECOMMENDED',
          wouldAutoMerge: true,
          mergegateMode: mode,
          commentResult,
          slackResult,
          log: `Recommend mode: posted PR #${pr.prNumber} analysis comment & notified #engineering (no merge performed)`,
        };
      } else {
        let mergeResult: { success: boolean; mergeCommit: string } | undefined;
        if (isAutoResolve) {
          wouldAutoMerge = false;
          try {
            mergeResult = await githubConnector.mergePR(pr.prNumber, 'squash', evaluatedSha);
          } catch (err) {
            if (isMergeConflictError(err)) {
              logger.warn({ err }, `[MERGEGATE] Head SHA changed during merge for PR #${pr.prNumber}; escalating without retry`);
              ctx.metadata['mergeFreshness'] = { ok: false, reason: 'head SHA changed during merge' };
              ctx.decision = 'ESCALATE';
              isAutoResolve = false;
              wouldAutoMerge = false;
            } else {
              throw err;
            }
          }
        }

        if (isAutoResolve && mergeResult) {
          const slackResult = await slackConnector.postMessage(
            '#engineering',
            `✅ PR #${pr.prNumber} auto-merged by NexAgent MergeGate: "${pr.title}" (CCEP: ${ctx.ccepScore.toFixed(3)}, commit: ${mergeResult.mergeCommit.slice(0, 12)})`
          );
          ctx.metadata['wouldAutoMerge'] = false;
          ctx.stepResults['execute_or_escalate'] = {
            action: 'PR_AUTO_MERGED',
            mergeResult,
            slackResult,
            mergegateMode: mode,
            log: `Squash-merged PR #${pr.prNumber} (commit ${mergeResult.mergeCommit.slice(0, 10)}) & notified #engineering`,
          };
        } else {
          const pre = ctx.metadata['mergePreconditions'] as MergePreconditions | undefined;
          const freshness = ctx.metadata['mergeFreshness'] as MergeFreshnessCheck | undefined;
          const reason = freshness && !freshness.ok
            ? `merge freshness failed: ${freshness.reason}`
            : pre && !pre.allPassed
              ? `preconditions failed: ${pre.failures.join('; ')}`
              : `score ${ctx.ccepScore.toFixed(3)} ≥ numeric gate ${ctx.threshold}`;
          await githubConnector.requestReview(pr.prNumber, ['senior-dev-team']);
          const slackResult = await slackConnector.postAlert(
            '#code-review',
            'HIGH',
            `👀 PR #${pr.prNumber} escalated for senior review: "${pr.title}" by ${pr.author} (${reason}). Branch: \`${pr.branch}\``
          );
          ctx.metadata['wouldAutoMerge'] = false;
          ctx.stepResults['execute_or_escalate'] = {
            action: 'PR_ESCALATED_FOR_REVIEW',
            escalationReason: reason,
            slackResult,
            mergegateMode: mode,
            log: `Escalated PR #${pr.prNumber} to senior-dev-team (${reason}) & alerted #code-review`,
          };
        }
      }

      await recordDecision(ctx, {
        logTag: 'MERGEGATE',
        signalBreakdown: {
          ...(ctx.signalBreakdown || {}),
          wouldAutoMerge,
        },
      });

      return ctx;
    },
  },
];
