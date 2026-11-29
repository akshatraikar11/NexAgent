import { describe, it, expect, vi } from 'vitest';
import { DAGPlanner } from '../../src/orchestrator/dag.js';
import { Step, PipelineContext } from '../../src/orchestrator/types.js';
import { runPipeline } from '../../src/orchestrator/runner.js';

describe('DSA: DAG (Directed Acyclic Graph) Execution Engine', () => {
  const dummyContext: PipelineContext = {
    runId: 'test-dag-run',
    kbMatches: [],
    llmResponse: '',
    geminiConfidence: 0,
    groqConfidence: 0,
    cosineSimilarity: 0,
    modelConfidence: 0.9,
    dualModelAgreed: true,
    guardrailFlags: [],
    guardrailFlagCount: 0,
    normalizedGuardrailScore: 0,
    historicalErrorRate: 0.1,
    actionReversibilityWeight: 0.2,
    ccepScore: 0.2,
    threshold: 0.32,
    decision: 'PENDING',
    stepResults: {},
    metadata: {},
  };

  it('correctly partitions independent steps into concurrent waves using Kahn algorithm', () => {
    const steps: Step[] = [
      { name: 'fetch', tool: 'mock', action: 'get', dependsOn: [], execute: vi.fn() },
      { name: 'classify', tool: 'mock', action: 'parse', dependsOn: ['fetch'], execute: vi.fn() },
      { name: 'search_kb', tool: 'mock', action: 'query', dependsOn: ['fetch'], execute: vi.fn() },
      { name: 'llm', tool: 'mock', action: 'gen', dependsOn: ['classify', 'search_kb'], execute: vi.fn() },
    ];

    const waves = DAGPlanner.planWaves(steps);

    expect(waves.length).toBe(3);
    expect(waves[0].map((s) => s.name)).toEqual(['fetch']);
    // classify and search_kb are both in Wave 2 to run in parallel
    expect(waves[1].map((s) => s.name).sort()).toEqual(['classify', 'search_kb']);
    expect(waves[2].map((s) => s.name)).toEqual(['llm']);
  });

  it('falls back to sequential waves if no steps define dependsOn', () => {
    const steps: Step[] = [
      { name: 'step1', tool: 'mock', action: 'act', execute: vi.fn() },
      { name: 'step2', tool: 'mock', action: 'act', execute: vi.fn() },
      { name: 'step3', tool: 'mock', action: 'act', execute: vi.fn() },
    ];

    const waves = DAGPlanner.planWaves(steps);
    expect(waves.length).toBe(3);
    expect(waves[0][0].name).toBe('step1');
    expect(waves[1][0].name).toBe('step2');
    expect(waves[2][0].name).toBe('step3');
  });

  it('detects cycles and throws a descriptive error', () => {
    const cyclicSteps: Step[] = [
      { name: 'A', tool: 'mock', action: 'act', dependsOn: ['B'], execute: vi.fn() },
      { name: 'B', tool: 'mock', action: 'act', dependsOn: ['A'], execute: vi.fn() },
    ];

    expect(() => DAGPlanner.planWaves(cyclicSteps)).toThrow(/Cycle detected/);
  });

  it('runs concurrent steps and merges their context in runPipeline', async () => {
    const executionOrder: string[] = [];

    const steps: Step[] = [
      {
        name: 'step_init',
        tool: 'mock',
        action: 'init',
        dependsOn: [],
        execute: async (ctx) => {
          executionOrder.push('step_init');
          ctx.metadata['init'] = true;
          return ctx;
        },
      },
      {
        name: 'step_parallel_a',
        tool: 'mock',
        action: 'branch_a',
        dependsOn: ['step_init'],
        execute: async (ctx) => {
          executionOrder.push('step_parallel_a');
          ctx.metadata['branch_a_done'] = true;
          ctx.stepResults['step_parallel_a'] = { ok: true };
          return ctx;
        },
      },
      {
        name: 'step_parallel_b',
        tool: 'mock',
        action: 'branch_b',
        dependsOn: ['step_init'],
        execute: async (ctx) => {
          executionOrder.push('step_parallel_b');
          ctx.metadata['branch_b_done'] = true;
          ctx.stepResults['step_parallel_b'] = { ok: true };
          return ctx;
        },
      },
      {
        name: 'step_join',
        tool: 'mock',
        action: 'join',
        dependsOn: ['step_parallel_a', 'step_parallel_b'],
        execute: async (ctx) => {
          executionOrder.push('step_join');
          ctx.decision = 'AUTO_RESOLVE';
          return ctx;
        },
      },
    ];

    const finalCtx = await runPipeline(steps, { ...dummyContext, runId: 'dag-exec-test' });

    expect(executionOrder[0]).toBe('step_init');
    expect(executionOrder).toContain('step_parallel_a');
    expect(executionOrder).toContain('step_parallel_b');
    expect(executionOrder[3]).toBe('step_join');

    expect(finalCtx.metadata['init']).toBe(true);
    expect(finalCtx.metadata['branch_a_done']).toBe(true);
    expect(finalCtx.metadata['branch_b_done']).toBe(true);
    expect(finalCtx.stepResults['step_parallel_a']).toEqual({ ok: true });
    expect(finalCtx.stepResults['step_parallel_b']).toEqual({ ok: true });
    expect(finalCtx.decision).toBe('AUTO_RESOLVE');
  });
});

