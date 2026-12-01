import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../src/orchestrator/runner.js';
import { CI_TRIAGE_STEPS } from '../../src/pipelines/ci-triage.pipeline.js';
import { PipelineContext } from '../../src/orchestrator/types.js';
import { prisma } from '../../src/db/client.js';

describe('Stretch Pipeline 4: CI Test Triage End-to-End Test', () => {
  const originalMock = process.env.MOCK_MODE;

  beforeEach(async () => {
    process.env.MOCK_MODE = 'true';
    try {
      await prisma.testRunHistory.deleteMany({ where: { kind: 'test' } });
      await prisma.category.updateMany({
        where: { name: { in: ['CI:flaky', 'CI:regression'] } },
        data: { totalDecisions: 0, overrideCount: 0 },
      });
    } catch (_) {}
  });

  afterEach(async () => {
    if (originalMock !== undefined) process.env.MOCK_MODE = originalMock;
    else delete process.env.MOCK_MODE;
    try {
      await prisma.decision.deleteMany({ where: { pipelineRunId: { in: ['ci-triage-run-401', 'ci-triage-run-402'] } } });
      await prisma.stepLog.deleteMany({ where: { pipelineRunId: { in: ['ci-triage-run-401', 'ci-triage-run-402'] } } });
      await prisma.pipelineRun.deleteMany({ where: { id: { in: ['ci-triage-run-401', 'ci-triage-run-402'] } } });
      await prisma.testRunHistory.deleteMany({ where: { kind: 'test' } });
      await prisma.category.updateMany({
        where: { name: { in: ['CI:flaky', 'CI:regression'] } },
        data: { totalDecisions: 0, overrideCount: 0 },
      });
    } catch (_) {}
  });

  it('Flaky test (RUN-1002) → AUTO_RESOLVE (retry)', async () => {
    const initialContext: PipelineContext = {
      runId: 'ci-triage-run-401',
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
      threshold: 0.60,
      decision: 'PENDING',
      stepResults: {},
      metadata: { ciRunId: 'RUN-1002' },
      actionType: 'status_change',
    };

    try {
      await prisma.pipelineRun.upsert({
        where: { id: initialContext.runId },
        update: { status: 'PENDING' },
        create: { id: initialContext.runId, type: 'CI_TRIAGE', status: 'PENDING' },
      });
    } catch (_) {}

    const finalCtx = await runPipeline(CI_TRIAGE_STEPS, initialContext, { backoffBaseMs: 1 });

    // Assert all 5 step results are present
    expect(finalCtx.stepResults['fetch_ci_run']).toBeDefined();
    expect(finalCtx.stepResults['analyze_failure']).toBeDefined();
    expect(finalCtx.stepResults['run_guardrails']).toBeDefined();
    expect(finalCtx.stepResults['ccep_evaluate']).toBeDefined();
    expect(finalCtx.stepResults['execute_or_escalate']).toBeDefined();

    // Flaky test → low CCEP → AUTO_RESOLVE
    expect(finalCtx.decision).toBe('AUTO_RESOLVE');
    expect(finalCtx.ccepScore).toBeLessThan(0.60);
  });

  it('Real regression (RUN-1001) → ESCALATE (block PR)', async () => {
    const initialContext: PipelineContext = {
      runId: 'ci-triage-run-402',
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
      threshold: 0.60,
      decision: 'PENDING',
      stepResults: {},
      metadata: { ciRunId: 'RUN-1001' },
      actionType: 'status_change',
    };

    try {
      await prisma.pipelineRun.upsert({
        where: { id: initialContext.runId },
        update: { status: 'PENDING' },
        create: { id: initialContext.runId, type: 'CI_TRIAGE', status: 'PENDING' },
      });
    } catch (_) {}

    const finalCtx = await runPipeline(CI_TRIAGE_STEPS, initialContext, { backoffBaseMs: 1 });

    // Assert all 5 step results are present
    expect(finalCtx.stepResults['fetch_ci_run']).toBeDefined();
    expect(finalCtx.stepResults['analyze_failure']).toBeDefined();
    expect(finalCtx.stepResults['run_guardrails']).toBeDefined();
    expect(finalCtx.stepResults['ccep_evaluate']).toBeDefined();
    expect(finalCtx.stepResults['execute_or_escalate']).toBeDefined();

    // Real regression → high CCEP → ESCALATE
    expect(finalCtx.decision).toBe('ESCALATE');
    expect(finalCtx.ccepScore).toBeGreaterThanOrEqual(0.60);
  });
});
