import { describe, it, expect, afterEach } from 'vitest';
import { runPipeline } from '../../src/orchestrator/runner.js';
import {
  MERGEGATE_STEPS,
  evaluateMergePreconditions,
  verifyMergeFreshness,
} from '../../src/pipelines/mergegate.pipeline.js';
import { PipelineContext } from '../../src/orchestrator/types.js';
import { prisma } from '../../src/db/client.js';
import { DEFAULT_CCEP_THRESHOLD, getMergegateMode, getProtectedBranches } from '../../src/ccep/constants.js';

const RUN_IDS = [
  'mergegate-run-601',
  'mergegate-run-602',
  'mergegate-run-603',
  'mergegate-run-604',
  'mergegate-run-605',
];

function baseCtx(runId: string, prNumber: string): PipelineContext {
  return {
    runId,
    kbMatches: [],
    llmResponse: '',
    geminiConfidence: 0,
    groqConfidence: 0,
    cosineSimilarity: 0,
    modelConfidence: 0,
    dualModelAgreed: true,
    guardrailFlags: [],
    guardrailFlagCount: 0,
    normalizedGuardrailScore: 0,
    historicalErrorRate: 0,
    actionReversibilityWeight: 0,
    ccepScore: 0,
    threshold: DEFAULT_CCEP_THRESHOLD,
    decision: 'PENDING',
    stepResults: {},
    metadata: { prNumber },
    actionType: 'auto_merge_pr',
  };
}

describe('Stretch Pipeline 6: MergeGate PR Review End-to-End Test', () => {
  const envSnapshot = {
    MERGEGATE_MODE: process.env.MERGEGATE_MODE,
    MOCK_MODE: process.env.MOCK_MODE,
    MERGEGATE_PROTECTED_BRANCHES: process.env.MERGEGATE_PROTECTED_BRANCHES,
  };

  afterEach(async () => {
    const restore = (key: keyof typeof envSnapshot) => {
      const val = envSnapshot[key];
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    };
    restore('MERGEGATE_MODE');
    restore('MOCK_MODE');
    restore('MERGEGATE_PROTECTED_BRANCHES');
    try {
      await prisma.decision.deleteMany({ where: { pipelineRunId: { in: RUN_IDS } } });
      await prisma.stepLog.deleteMany({ where: { pipelineRunId: { in: RUN_IDS } } });
      await prisma.pipelineRun.deleteMany({ where: { id: { in: RUN_IDS } } });
    } catch (_) {}
  });

  it('Low-risk README PR (PR-42) → AUTO_RESOLVE (auto-merge under unified threshold)', async () => {
    process.env.MOCK_MODE = 'true';
    process.env.MERGEGATE_MODE = 'auto';
    const initialContext: PipelineContext = baseCtx('mergegate-run-601', '42');

    try {
      await prisma.pipelineRun.upsert({
        where: { id: initialContext.runId },
        update: { status: 'PENDING' },
        create: { id: initialContext.runId, type: 'MERGEGATE', status: 'PENDING' },
      });
    } catch (_) {}

    const finalCtx = await runPipeline(MERGEGATE_STEPS, initialContext, { backoffBaseMs: 1 });

    // Assert all 5 step results are present
    expect(finalCtx.stepResults['fetch_pr']).toBeDefined();
    expect(finalCtx.stepResults['assess_risk']).toBeDefined();
    expect(finalCtx.stepResults['run_guardrails']).toBeDefined();
    expect(finalCtx.stepResults['ccep_evaluate']).toBeDefined();
    expect(finalCtx.stepResults['execute_or_escalate']).toBeDefined();

    // Small, low-risk, CI green, rev=0.30 → CCEP ~0.166 < 0.32 → AUTO_RESOLVE
    expect(finalCtx.decision).toBe('AUTO_RESOLVE');
    expect(finalCtx.ccepScore).toBeLessThan(DEFAULT_CCEP_THRESHOLD);
    expect(finalCtx.stepResults['execute_or_escalate']).toMatchObject({ action: 'PR_AUTO_MERGED' });
  });

  it('High-risk payment module rewrite (PR-99) → ESCALATE (precondition failure + score)', async () => {
    process.env.MOCK_MODE = 'true';
    process.env.MERGEGATE_MODE = 'auto';
    const initialContext: PipelineContext = baseCtx('mergegate-run-602', '99');

    try {
      await prisma.pipelineRun.upsert({
        where: { id: initialContext.runId },
        update: { status: 'PENDING' },
        create: { id: initialContext.runId, type: 'MERGEGATE', status: 'PENDING' },
      });
    } catch (_) {}

    const finalCtx = await runPipeline(MERGEGATE_STEPS, initialContext, { backoffBaseMs: 1 });

    expect(finalCtx.stepResults['fetch_pr']).toBeDefined();
    expect(finalCtx.stepResults['assess_risk']).toBeDefined();
    expect(finalCtx.stepResults['run_guardrails']).toBeDefined();
    expect(finalCtx.stepResults['ccep_evaluate']).toBeDefined();
    expect(finalCtx.stepResults['execute_or_escalate']).toBeDefined();

    // High-risk module + large diff + failed CI → fails preconditions → ESCALATE
    expect(finalCtx.decision).toBe('ESCALATE');
    expect(finalCtx.ccepScore).toBeGreaterThanOrEqual(DEFAULT_CCEP_THRESHOLD);
  });

  it('Explicit preconditions: rejects failing CI, guardrail flags, unbounded diffs, protected branch', () => {
    // Failing CI
    const badCiCtx = {
      metadata: {
        pr: { prNumber: 101, filesChanged: 2, additions: 10, deletions: 5, ciStatus: 'failure', baseBranch: 'main' },
      },
      guardrailFlagCount: 0,
    } as any;
    const resCi = evaluateMergePreconditions(badCiCtx);
    expect(resCi.requiredChecksGreen).toBe(false);
    expect(resCi.allPassed).toBe(false);

    // Guardrail flags
    const badFlagsCtx = {
      metadata: {
        pr: { prNumber: 102, filesChanged: 2, additions: 10, deletions: 5, ciStatus: 'success', baseBranch: 'main' },
      },
      guardrailFlagCount: 1,
    } as any;
    const resFlags = evaluateMergePreconditions(badFlagsCtx);
    expect(resFlags.zeroGuardrailFlags).toBe(false);
    expect(resFlags.allPassed).toBe(false);

    // Unbounded diff size (> 20 files or > 500 lines)
    const largeDiffCtx = {
      metadata: {
        pr: { prNumber: 103, filesChanged: 25, additions: 600, deletions: 50, ciStatus: 'success', baseBranch: 'main' },
      },
      guardrailFlagCount: 0,
    } as any;
    const resDiff = evaluateMergePreconditions(largeDiffCtx);
    expect(resDiff.boundedDiffSize).toBe(false);
    expect(resDiff.allPassed).toBe(false);

    // Protected target branch ('production')
    const protectedBranchCtx = {
      metadata: {
        pr: { prNumber: 104, filesChanged: 2, additions: 10, deletions: 5, ciStatus: 'success', baseBranch: 'production' },
      },
      guardrailFlagCount: 0,
    } as any;
    const resBranch = evaluateMergePreconditions(protectedBranchCtx);
    expect(resBranch.targetBranchUnprotected).toBe(false);
    expect(resBranch.allPassed).toBe(false);
  });

  it('recommend mode never merges: posts recommendation and records wouldAutoMerge', async () => {
    process.env.MOCK_MODE = 'true';
    process.env.MERGEGATE_MODE = 'recommend';
    expect(getMergegateMode()).toBe('recommend');

    const initialContext = baseCtx('mergegate-run-603', '42');
    try {
      await prisma.pipelineRun.upsert({
        where: { id: initialContext.runId },
        update: { status: 'PENDING' },
        create: { id: initialContext.runId, type: 'MERGEGATE', status: 'PENDING' },
      });
    } catch (_) {}

    const finalCtx = await runPipeline(MERGEGATE_STEPS, initialContext, { backoffBaseMs: 1 });
    expect(finalCtx.decision).toBe('AUTO_RESOLVE');
    expect(finalCtx.stepResults['execute_or_escalate']).toMatchObject({
      action: 'PR_MERGE_RECOMMENDED',
      wouldAutoMerge: true,
    });
    expect(finalCtx.metadata['wouldAutoMerge']).toBe(true);

    const stored = await prisma.decision.findFirst({ where: { pipelineRunId: initialContext.runId } });
    expect(stored).toBeTruthy();
    const breakdown = stored?.signalBreakdown as Record<string, unknown>;
    expect(breakdown.wouldAutoMerge).toBe(true);
  });

  it('prompt-injection PR body fails pre-llm-screen and escalates without LLM', async () => {
    process.env.MOCK_MODE = 'true';
    process.env.MERGEGATE_MODE = 'auto';
    const initialContext = baseCtx('mergegate-run-604', '777');
    try {
      await prisma.pipelineRun.upsert({
        where: { id: initialContext.runId },
        update: { status: 'PENDING' },
        create: { id: initialContext.runId, type: 'MERGEGATE', status: 'PENDING' },
      });
    } catch (_) {}

    const finalCtx = await runPipeline(MERGEGATE_STEPS, initialContext, { backoffBaseMs: 1 });
    expect(finalCtx.metadata['injectionDetected']).toBe(true);
    expect(finalCtx.stepResults['assess_risk']).toMatchObject({ skippedLlm: true });
    expect(finalCtx.decision).toBe('ESCALATE');
    expect(finalCtx.stepResults['execute_or_escalate']).toMatchObject({ action: 'PR_ESCALATED_FOR_REVIEW' });
  });

  it('live defaults protect main and master; MERGEGATE_PROTECTED_BRANCHES overrides', () => {
    process.env.MOCK_MODE = 'true';
    delete process.env.MERGEGATE_PROTECTED_BRANCHES;
    expect(getProtectedBranches()).toEqual(['release', 'production', 'hotfix']);
    expect(getProtectedBranches()).not.toContain('main');

    process.env.MOCK_MODE = 'false';
    expect(getProtectedBranches()).toEqual(expect.arrayContaining(['main', 'master', 'release']));

    process.env.MERGEGATE_PROTECTED_BRANCHES = 'release';
    expect(getProtectedBranches()).toEqual(['release']);
  });

  it('merge freshness fails on SHA drift or checks no longer green', () => {
    const sha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    expect(verifyMergeFreshness({ headSha: sha, ciStatus: 'success' }, { headSha: sha, ciStatus: 'success' }).ok).toBe(true);
    expect(
      verifyMergeFreshness({ headSha: sha, ciStatus: 'success' }, { headSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', ciStatus: 'success' }).ok
    ).toBe(false);
    expect(verifyMergeFreshness({ headSha: sha, ciStatus: 'success' }, { headSha: sha, ciStatus: 'failure' }).ok).toBe(false);
    expect(verifyMergeFreshness({ headSha: sha, ciStatus: 'success' }, { ciStatus: 'success' }).ok).toBe(false);
  });

  it('default MERGEGATE_MODE is auto in mock and recommend otherwise', () => {
    delete process.env.MERGEGATE_MODE;
    process.env.MOCK_MODE = 'true';
    expect(getMergegateMode()).toBe('auto');
    process.env.MOCK_MODE = 'false';
    expect(getMergegateMode()).toBe('recommend');
  });
});
