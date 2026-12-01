import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../src/orchestrator/runner.js';
import { TICKET_TRIAGE_STEPS } from '../../src/pipelines/ticket-triage.pipeline.js';
import { PipelineContext } from '../../src/orchestrator/types.js';
import { sseManager, SSEEventData } from '../../src/sse/manager.js';

describe('SSE Streaming Engine - Concurrent Load Test (≥5 Runs)', () => {
  const originalMock = process.env.MOCK_MODE;
  beforeEach(() => { process.env.MOCK_MODE = 'true'; });
  afterEach(() => {
    if (originalMock !== undefined) process.env.MOCK_MODE = originalMock;
    else delete process.env.MOCK_MODE;
  });
  // Timeout raised to 60s: 5 concurrent triage pipelines, some trigger real host remediation
  // (JIRA-101 is a VPN ticket → PowerShell DNS/RasMan commands per run).
  it('Executes 5 concurrent pipeline runs with 0 dropped events and strict per-ticket ordering', { timeout: 60000 }, async () => {
    const runCount = 5;
    const receivedEventsByRun: Map<string, SSEEventData[]> = new Map();

    // Create 5 concurrent initial contexts
    const runs = Array.from({ length: runCount }).map((_, index) => {
      const runId = `sse-load-run-${index + 1}`;
      receivedEventsByRun.set(runId, []);

      const context: PipelineContext = {
        runId,
        ticketId: `JIRA-10${index + 1}`,
        externalTicketId: `JIRA-10${(index % 3) + 1}`,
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
        actionReversibilityWeight: 0.3,
        ccepScore: 0,
        threshold: 0.6,
        decision: 'PENDING',
        stepResults: {},
        metadata: {},
      };

      return { runId, context };
    });

    // Intercept SSE emissions for each run
    const originalEmitEvent = sseManager.emitEvent.bind(sseManager);
    sseManager.emitEvent = (runId: string, event: SSEEventData) => {
      const list = receivedEventsByRun.get(runId);
      if (list) {
        list.push(event);
      }
      originalEmitEvent(runId, event);
    };

    // Execute all 5 pipelines concurrently
    const results = await Promise.all(
      runs.map((r) => runPipeline(TICKET_TRIAGE_STEPS, r.context, { backoffBaseMs: 1 }))
    );

    expect(results).toHaveLength(5);

    // Verify per-run DAG wave completion ordering and zero dropped events:
    // Wave 1: fetch_ticket, Wave 2 (parallel): classify_itil || search_kb, Waves 3..6: sequential tail
    for (const r of runs) {
      const events = receivedEventsByRun.get(r.runId);
      expect(events).toBeDefined();

      // Each step emits at least STARTED and COMPLETED events -> at least 14 events per run
      expect(events!.length).toBeGreaterThanOrEqual(14);

      const completedSteps = events!
        .filter((e) => e.status === 'COMPLETED' && e.stepName !== 'pipeline')
        .map((e) => e.stepName);

      expect(completedSteps[0]).toBe('fetch_ticket');
      expect(completedSteps.slice(1, 3).sort()).toEqual(['classify_itil', 'search_kb']);
      expect(completedSteps.slice(3)).toEqual([
        'generate_response',
        'run_guardrails',
        'ccep_evaluate',
        'execute_or_escalate',
      ]);
    }

    // Restore emitEvent
    sseManager.emitEvent = originalEmitEvent;
  });
});
