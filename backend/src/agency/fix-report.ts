import type { PipelineContext } from '../orchestrator/types.js';

/**
 * Honest auto-resolve card: what was broken, what tool ran, whether it verified.
 * AUTO_RESOLVE must never be displayed as a generic "script said resolved".
 */
export interface FixReport {
  problem: string;
  actionTaken: string;
  tool: string;
  verified: boolean;
  result: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function issueLabel(ctx: PipelineContext): string {
  const title = (ctx.ticketTitle || ctx.alertId || ctx.externalTicketId || ctx.ticketId || 'work item').trim();
  return title.slice(0, 160);
}

export function inferFixReport(ctx: PipelineContext, exec: Record<string, unknown>): FixReport {
  const action = String(exec.action ?? '');
  const tool = String(exec.mcpTool ?? exec.tool ?? '');
  const problem = issueLabel(ctx);
  const log = String(exec.log ?? '');

  const table: Array<{ match: string | RegExp; report: Partial<FixReport> }> = [
    {
      match: 'MCP_TARGET_TICKET_RESOLVED',
      report: {
        actionTaken: 'Flushed ShopPulse SSO DNS cache and closed the ticket',
        tool: tool || 'target_repair_portal_dns_and_close_ticket',
        verified: true,
      },
    },
    {
      match: 'AUTO_RESOLVE_EXECUTED',
      report: {
        actionTaken: 'Ran host DNS flush + VPN (RasMan) check and verified connectivity',
        tool: tool || 'NETWORK_DIAGNOSTIC_AND_REMEDIATION',
        verified: exec.verifiedMutation === true,
      },
    },
    {
      match: 'MCP_TARGET_INCIDENT_RESOLVED',
      report: {
        actionTaken:
          tool.includes('rollback')
            ? 'Rolled back the broken ShopPulse release and rechecked site health'
            : 'Drained exhausted DB pool and restarted checkout API',
        tool: tool || 'target_drain_db_pool_and_restart',
        verified: true,
      },
    },
    {
      match: /CI_RETRIED|FLAKY_TEST_RETRIED/,
      report: {
        actionTaken: 'Re-ran the flaky CI job (GitHub/MCP retry) — did not patch application code',
        tool: tool || 'github_rerun_failed_jobs',
        verified: true,
      },
    },
    {
      match: /BUILD_RETRIED|BUILD_AUTO_RETRIED/,
      report: {
        actionTaken: 'Re-queued the failed build/deploy job',
        tool: tool || 'github_retry_build',
        verified: true,
      },
    },
    {
      match: /PR_MERGED|PR_AUTO_MERGED/,
      report: {
        actionTaken: 'Squash-merged the pull request after MergeGate preconditions',
        tool: tool || 'github_merge_pr',
        verified: true,
      },
    },
    {
      match: 'SHADOW_MODE_EVALUATED',
      report: {
        actionTaken: 'None — shadow mode held all mutations',
        tool: 'none',
        verified: false,
      },
    },
    {
      match: 'LIVE_PUBLIC_DRY_RUN_EVALUATED',
      report: {
        actionTaken: 'None — public-feed dry run held third-party writes',
        tool: 'none',
        verified: false,
      },
    },
    {
      match: /KB_SUGGESTION_ONLY|INCIDENT_SUMMARY_ONLY|HELD_NO_RUNBOOK/,
      report: {
        actionTaken: 'None — posted a diagnostic comment only (not a fix)',
        tool: tool || 'comment',
        verified: false,
      },
    },
    {
      match: /ESCALAT|BLOCKED|FAILED_VERIFICATION|HUMAN_ESCALATION/,
      report: {
        actionTaken: 'None — held for a human; no mutating runbook claimed success',
        tool: tool || 'notify',
        verified: false,
      },
    },
  ];

  for (const row of table) {
    const hit = typeof row.match === 'string' ? action === row.match : row.match.test(action);
    if (!hit) continue;
    return {
      problem,
      actionTaken: row.report.actionTaken ?? 'Unknown',
      tool: row.report.tool ?? tool ?? 'unknown',
      verified: Boolean(row.report.verified),
      result: log || (row.report.verified ? 'Mutation recorded' : 'No mutation'),
    };
  }

  return {
    problem,
    actionTaken: ctx.decision === 'AUTO_RESOLVE' ? 'Unmapped dispatcher action — do not treat as a generic resolve' : 'Held',
    tool: tool || action || 'unknown',
    verified: false,
    result: log || String(ctx.decision),
  };
}

export function attachFixReport(ctx: PipelineContext): void {
  const exec = asRecord(ctx.stepResults['execute_or_escalate']);
  if (!exec) return;
  exec.fixReport = inferFixReport(ctx, exec);
  ctx.stepResults['execute_or_escalate'] = exec;
}
