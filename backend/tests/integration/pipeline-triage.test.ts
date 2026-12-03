import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../src/orchestrator/runner.js';
import { TICKET_TRIAGE_STEPS } from '../../src/pipelines/ticket-triage.pipeline.js';
import { makeTestCtx } from '../helpers/pipeline-context.js';

describe('Mandatory Pipeline 1: Ticket Triage End-to-End Test', () => {
  const originalMock = process.env.MOCK_MODE;
  beforeEach(() => { process.env.MOCK_MODE = 'true'; });
  afterEach(() => {
    if (originalMock !== undefined) process.env.MOCK_MODE = originalMock;
    else delete process.env.MOCK_MODE;
  });
  // JIRA-104 (Password Reset — no VPN/DNS keywords) has no mutating runbook.
  // CCEP may score AUTO_RESOLVE, but execute_or_escalate must not claim a fix.
  it('Executes Ticket Triage pipeline and logs state transitions across all 7 steps', async () => {
    const initialContext = makeTestCtx({
      runId: 'triage-run-104',
      ticketId: 'JIRA-104',
      externalTicketId: 'JIRA-104',
      historicalErrorRate: 0.10,
      actionReversibilityWeight: 0.30,
      threshold: 0.33,
    });

    const finalCtx = await runPipeline(TICKET_TRIAGE_STEPS, initialContext, { backoffBaseMs: 1 });

    // All 7 step results must be populated
    expect(finalCtx.stepResults['fetch_ticket']).toBeDefined();
    expect(finalCtx.stepResults['classify_itil']).toBeDefined();
    expect(finalCtx.stepResults['search_kb']).toBeDefined();
    expect(finalCtx.stepResults['generate_response']).toBeDefined();
    expect(finalCtx.stepResults['run_guardrails']).toBeDefined();
    expect(finalCtx.stepResults['ccep_evaluate']).toBeDefined();
    expect(finalCtx.stepResults['execute_or_escalate']).toBeDefined();

    expect(finalCtx.ccepScore).toBeLessThan(0.33);
    expect(finalCtx.metadata['ccepWantedAutoResolve']).toBe(true);
    expect(finalCtx.decision).toBe('ESCALATE');
    expect((finalCtx.stepResults['execute_or_escalate'] as { action?: string }).action).toBe('KB_SUGGESTION_ONLY');
  });

  it('VPN/DNS tickets AUTO_RESOLVE only after verified host remediator mutation', async () => {
    const initialContext = makeTestCtx({
      runId: 'triage-run-vpn-101',
      ticketId: 'JIRA-101',
      externalTicketId: 'JIRA-101',
      ticketTitle: 'VPN Connection & DNS Cache Failure',
      ticketDescription: 'RasMan and DNS cache degraded on local laptop.',
      category: 'IT_SUPPORT',
      historicalErrorRate: 0.10,
      actionReversibilityWeight: 0.30,
      threshold: 0.33,
    });

    const finalCtx = await runPipeline(TICKET_TRIAGE_STEPS, initialContext, { backoffBaseMs: 1 });
    expect(finalCtx.decision).toBe('AUTO_RESOLVE');
    const exec = finalCtx.stepResults['execute_or_escalate'] as { action?: string; verifiedMutation?: boolean };
    expect(exec.action).toBe('AUTO_RESOLVE_EXECUTED');
    expect(exec.verifiedMutation).toBe(true);
  });
});
