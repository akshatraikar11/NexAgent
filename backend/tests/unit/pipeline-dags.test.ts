import { describe, it, expect } from 'vitest';
import { DAGPlanner } from '../../src/orchestrator/dag.js';
import { getPipelineSteps } from '../../src/orchestrator/registry.js';
import { buildInitialContext } from '../../src/orchestrator/build-context.js';
import { PipelineType } from '../../src/orchestrator/types.js';

describe('Phase 0 — All 6 Pipelines DAG Waves & Shared Context', () => {
  const expectedWaves: Record<PipelineType, string[][]> = {
    TICKET_TRIAGE: [
      ['fetch_ticket'],
      ['classify_itil', 'search_kb'],
      ['generate_response'],
      ['run_guardrails'],
      ['ccep_evaluate'],
      ['execute_or_escalate'],
    ],
    INCIDENT_RESPONSE: [
      ['parse_alert'],
      ['classify_severity', 'correlate_history'],
      ['generate_response'],
      ['run_guardrails'],
      ['ccep_evaluate'],
      ['execute_or_escalate'],
    ],
    KB_SELF_LEARNING: [
      ['extract_solution'],
      ['quality_gate', 'run_guardrails'],
      ['ingest_kb'],
    ],
    CI_TRIAGE: [
      ['fetch_ci_run'],
      ['fetch_test_history', 'analyze_failure'],
      ['run_guardrails'],
      ['ccep_evaluate'],
      ['execute_or_escalate'],
    ],
    BUILD_DEPLOY: [
      ['fetch_build'],
      ['fetch_build_history', 'classify_error'],
      ['run_guardrails'],
      ['ccep_evaluate'],
      ['execute_or_escalate'],
    ],
    MERGEGATE: [
      ['fetch_pr', 'fetch_diff'],
      ['assess_risk'],
      ['run_guardrails'],
      ['ccep_evaluate'],
      ['execute_or_escalate'],
    ],
  };

  for (const [type, expected] of Object.entries(expectedWaves) as [PipelineType, string[][]][]) {
    it(`${type} defines explicit acyclic dependsOn waves with parallel fan-out`, () => {
      const steps = getPipelineSteps(type);
      expect(steps.some((s) => Array.isArray(s.dependsOn))).toBe(true);

      const waves = DAGPlanner.planWaves(steps);
      const waveNames = waves.map((wave) => wave.map((s) => s.name));
      expect(waveNames).toEqual(expected);

      // Every pipeline must have at least one parallel wave (size >= 2)
      expect(waves.some((wave) => wave.length >= 2)).toBe(true);
    });
  }

  it('buildInitialContext builds valid defaults for API and webhook pipelines', () => {
    const ctx = buildInitialContext('INCIDENT_RESPONSE', {
      runId: 'run-ctx-1',
      alertId: 'INC-1',
      ticketTitle: 'Outage',
      ticketDescription: 'DB down',
      metadata: { source: 'INBOUND_WEBHOOK' },
    });

    expect(ctx.pipelineType).toBe('INCIDENT_RESPONSE');
    expect(ctx.runId).toBe('run-ctx-1');
    expect(ctx.decision).toBe('PENDING');
    expect(ctx.kbMatches).toEqual([]);
    expect(ctx.metadata.source).toBe('INBOUND_WEBHOOK');
    expect(ctx.metadata.explicitThreshold).toBeUndefined();

    const overridden = buildInitialContext('TICKET_TRIAGE', {
      runId: 'run-ctx-2',
      threshold: 0.45,
    });
    expect(overridden.threshold).toBe(0.45);
    expect(overridden.metadata.explicitThreshold).toBe(true);
  });

  it('allows single-step slice execution while rejecting unknown dependencies in multi-step DAGs', () => {
    const mergeSteps = getPipelineSteps('MERGEGATE');
    const executeOnly = mergeSteps.find((s) => s.name === 'execute_or_escalate')!;
    expect(DAGPlanner.planWaves([executeOnly])).toEqual([[executeOnly]]);

    expect(() =>
      DAGPlanner.planWaves([
        { name: 'a', tool: 't', action: 'x', dependsOn: ['missing'], execute: async (c) => c },
        { name: 'b', tool: 't', action: 'y', dependsOn: ['a'], execute: async (c) => c },
      ])
    ).toThrow(/depends on unknown step 'missing'/);
  });
});
