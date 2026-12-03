import { describe, it, expect } from 'vitest';
import { inferFixReport, attachFixReport } from '../../src/agency/fix-report.js';
import { makeTestCtx } from '../helpers/pipeline-context.js';

describe('FixReport action taker', () => {
  it('names the DNS MCP mutation instead of a generic AUTO_RESOLVE', () => {
    const report = inferFixReport(
      makeTestCtx({
        runId: 'fix-dns',
        ticketTitle: 'Customer SSO DNS stale',
        decision: 'AUTO_RESOLVE',
      }),
      {
        action: 'MCP_TARGET_TICKET_RESOLVED',
        mcpTool: 'target_repair_portal_dns_and_close_ticket',
        log: 'siteHealth=HEALTHY',
      }
    );
    expect(report.verified).toBe(true);
    expect(report.actionTaken).toMatch(/DNS/i);
    expect(report.tool).toBe('target_repair_portal_dns_and_close_ticket');
    expect(report.problem).toContain('SSO DNS');
  });

  it('does not mark comment-only as verified', () => {
    const report = inferFixReport(
      makeTestCtx({ runId: 'fix-kb', ticketTitle: 'Password reset', decision: 'ESCALATE' }),
      { action: 'KB_SUGGESTION_ONLY', log: 'held' }
    );
    expect(report.verified).toBe(false);
    expect(report.actionTaken).toMatch(/not a fix/i);
  });

  it('attaches fixReport onto execute_or_escalate', () => {
    const ctx = makeTestCtx({
      runId: 'fix-attach',
      ticketTitle: 'Flaky CI timeout',
      decision: 'AUTO_RESOLVE',
    });
    ctx.stepResults['execute_or_escalate'] = { action: 'FLAKY_TEST_RETRIED', log: 'new run RUN-9' };
    attachFixReport(ctx);
    const exec = ctx.stepResults['execute_or_escalate'] as { fixReport?: { verified: boolean; actionTaken: string } };
    expect(exec.fixReport?.verified).toBe(true);
    expect(exec.fixReport?.actionTaken).toMatch(/Re-ran/i);
  });
});
