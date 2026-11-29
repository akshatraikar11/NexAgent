import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GitHubMCPConnector, GitHubMergeConflictError } from '../../src/mcp/github.connector.js';
import { SlackMCPConnector } from '../../src/mcp/slack.connector.js';
import { MERGEGATE_STEPS } from '../../src/pipelines/mergegate.pipeline.js';
import { runPipeline } from '../../src/orchestrator/runner.js';
import { PipelineContext } from '../../src/orchestrator/types.js';
import { DEFAULT_CCEP_THRESHOLD } from '../../src/ccep/constants.js';
import { prisma } from '../../src/db/client.js';

function makeMergeCtx(runId: string, headSha: string): PipelineContext {
  return {
    runId,
    kbMatches: [],
    llmResponse: 'Safe docs update',
    geminiConfidence: 0.9,
    groqConfidence: 0.9,
    cosineSimilarity: 0.95,
    modelConfidence: 0.9,
    dualModelAgreed: true,
    guardrailFlags: [],
    guardrailFlagCount: 0,
    normalizedGuardrailScore: 0,
    historicalErrorRate: 0.1,
    actionReversibilityWeight: 0.3,
    ccepScore: 0.16,
    threshold: DEFAULT_CCEP_THRESHOLD,
    decision: 'AUTO_RESOLVE',
    actionType: 'auto_merge_pr',
    signalBreakdown: {
      modelConfidenceContribution: 0.0256,
      historicalErrorRateContribution: 0.0226,
      guardrailFlagsContribution: 0,
      actionReversibilityContribution: 0.1051,
      normalizedGuardrailScore: 0,
    },
    stepResults: {},
    metadata: {
      prNumber: '42',
      evaluatedHeadSha: headSha,
      pr: {
        prNumber: 42,
        title: 'Update README',
        author: 'jsmith',
        branch: 'docs/update-readme',
        baseBranch: 'develop',
        filesChanged: 1,
        additions: 5,
        deletions: 2,
        reviewsRequired: 1,
        ciStatus: 'success',
        riskLevel: 'low',
        touchedModules: ['README.md'],
        description: 'Docs only',
        createdAt: new Date().toISOString(),
        headSha,
      },
    },
  };
}

describe('MergeGate SHA-Pinned Merge (Item 1)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('(a) real-HTTP path sends expectedHeadSha in mergePR request body', async () => {
    process.env.MOCK_MODE = 'false';
    process.env.GITHUB_TOKEN = 'test-gh-token';
    process.env.GITHUB_REPO = 'acme/nexagent';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ sha: 'merged-commit-sha', merged: true, message: 'Pull Request successfully merged' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const connector = new GitHubMCPConnector();
    const result = await connector.mergePR(42, 'squash', 'eval-head-sha-1234');

    expect(result).toEqual({ success: true, mergeCommit: 'merged-commit-sha' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://api.github.com/repos/acme/nexagent/pulls/42/merge');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual({
      merge_method: 'squash',
      sha: 'eval-head-sha-1234',
    });
  });

  it('(b1) real-HTTP 409 throws GitHubMergeConflictError without falling back to mock or retrying', async () => {
    process.env.MOCK_MODE = 'false';
    process.env.GITHUB_TOKEN = 'test-gh-token';
    process.env.GITHUB_REPO = 'acme/nexagent';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Head branch was modified. Review and try the merge again.' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const connector = new GitHubMCPConnector();
    await expect(connector.mergePR(42, 'squash', 'stale-sha-999')).rejects.toBeInstanceOf(GitHubMergeConflictError);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('(b2) simulated 409 in execute_or_escalate escalates without retrying mergePR and records mergeFreshness', async () => {
    process.env.MOCK_MODE = 'false';
    process.env.MERGEGATE_MODE = 'auto';
    process.env.EXECUTION_MODE = 'auto';
    process.env.GITHUB_TOKEN = 'test-gh-token';
    process.env.GITHUB_REPO = 'acme/nexagent';

    const evaluatedSha = 'evaluated-sha-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const ctx = makeMergeCtx('mergegate-sha-409-test', evaluatedSha);

    vi.spyOn(GitHubMCPConnector.prototype, 'getPR').mockResolvedValueOnce({
      ...(ctx.metadata.pr as any),
      headSha: evaluatedSha,
      ciStatus: 'success',
    });
    const mergeSpy = vi
      .spyOn(GitHubMCPConnector.prototype, 'mergePR')
      .mockRejectedValue(new GitHubMergeConflictError(42, evaluatedSha, 'Head branch was modified'));
    const reviewSpy = vi
      .spyOn(GitHubMCPConnector.prototype, 'requestReview')
      .mockResolvedValue({ success: true });
    vi.spyOn(SlackMCPConnector.prototype, 'postAlert').mockResolvedValue({
      ok: true,
      ts: '123',
      channel: '#code-review',
      message: 'alerted',
    });
    vi.spyOn(prisma.decision, 'create').mockResolvedValue({} as any);

    const executeStep = MERGEGATE_STEPS.find((s) => s.name === 'execute_or_escalate')!;
    const finalCtx = await runPipeline([executeStep], ctx, { backoffBaseMs: 1 });

    expect(mergeSpy).toHaveBeenCalledTimes(1);
    expect(mergeSpy).toHaveBeenCalledWith(42, 'squash', evaluatedSha);
    expect(finalCtx.decision).toBe('ESCALATE');
    expect(finalCtx.metadata['mergeFreshness']).toEqual({
      ok: false,
      reason: 'head SHA changed during merge',
    });
    expect(finalCtx.metadata['wouldAutoMerge']).toBe(false);
    expect(reviewSpy).toHaveBeenCalledWith(42, ['senior-dev-team']);
    expect(finalCtx.stepResults['execute_or_escalate']).toMatchObject({
      action: 'PR_ESCALATED_FOR_REVIEW',
      escalationReason: 'merge freshness failed: head SHA changed during merge',
    });
  });

  it('(c) mock path still merges successfully with expectedHeadSha supplied', async () => {
    process.env.MOCK_MODE = 'true';
    process.env.MERGEGATE_MODE = 'auto';
    process.env.EXECUTION_MODE = 'auto';

    const ctx = makeMergeCtx('mergegate-sha-mock-test', 'sha-pr-42-mock');
    vi.spyOn(prisma.decision, 'create').mockResolvedValue({} as any);

    const executeStep = MERGEGATE_STEPS.find((s) => s.name === 'execute_or_escalate')!;
    const finalCtx = await executeStep.execute(ctx);

    expect(finalCtx.decision).toBe('AUTO_RESOLVE');
    expect(finalCtx.stepResults['execute_or_escalate']).toMatchObject({
      action: 'PR_AUTO_MERGED',
      mergeResult: { success: true },
    });
  });
});
