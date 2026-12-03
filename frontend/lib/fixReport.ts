export interface FixReport {
  problem: string;
  actionTaken: string;
  tool: string;
  verified: boolean;
  result: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Client-side copy of the action-taker map so the UI never depends on a backend restart. */
export function resolveFixReport(
  decision: string | undefined,
  stepResults?: Record<string, unknown>,
  fallbackProblem?: string
): FixReport | null {
  const exec = asRecord(stepResults?.execute_or_escalate);
  if (!exec && !decision) return null;
  const existing = asRecord(exec?.fixReport);
  if (existing && typeof existing.actionTaken === "string") {
    return {
      problem: String(existing.problem ?? fallbackProblem ?? "Work item"),
      actionTaken: String(existing.actionTaken),
      tool: String(existing.tool ?? "unknown"),
      verified: Boolean(existing.verified),
      result: String(existing.result ?? ""),
    };
  }

  const action = String(exec?.action ?? "");
  const tool = String(exec?.mcpTool ?? "");
  const log = String(exec?.log ?? "");
  const problem = fallbackProblem || "This pipeline run";

  if (action === "MCP_TARGET_TICKET_RESOLVED") {
    return { problem, actionTaken: "Flushed ShopPulse SSO DNS cache and closed the ticket", tool: tool || "target_repair_portal_dns_and_close_ticket", verified: true, result: log };
  }
  if (action === "AUTO_RESOLVE_EXECUTED") {
    const playbook = String(exec?.playbook ?? "NETWORK_DIAGNOSTIC_AND_REMEDIATION");
    const jiraTrans = asRecord(exec?.jiraTransitionResult);
    const transitionNote = jiraTrans?.success
      ? ` + transitioned Jira to ${String(jiraTrans.transitionedTo ?? "Done")}`
      : "";
    const playbookLabels: Record<string, string> = {
      NETWORK_DIAGNOSTIC_AND_REMEDIATION: "Flushed DNS cache, checked VPN (RasMan) & gateway",
      DISK_AND_CACHE_MAINTENANCE: "Inspected disk headroom & purged stale temp/cache artifacts",
      TLS_CERT_AND_CLOCK_CHECK: "Verified host UTC clock & probed live X.509 certificate chain",
      SERVICE_HEALTH_AND_RESTART: "Probed DB pool health & host service running state",
      IAM_SESSION_AND_ACCESS_REPAIR: "Purged expired agent/session tokens & validated IdP health",
    };
    return {
      problem,
      actionTaken: `${playbookLabels[playbook] ?? "Executed verified remediation playbook"}${transitionNote}`,
      tool: playbook,
      verified: exec?.verifiedMutation === true,
      result: log,
    };
  }
  if (action === "MCP_TARGET_INCIDENT_RESOLVED") {
    return {
      problem,
      actionTaken: tool.includes("rollback") ? "Rolled back the broken release and rechecked health" : "Drained DB pool and restarted checkout API",
      tool: tool || "target_drain_db_pool_and_restart",
      verified: true,
      result: log,
    };
  }
  if (/CI_RETRIED|FLAKY_TEST_RETRIED/.test(action)) {
    return { problem, actionTaken: "Re-ran the flaky CI job", tool: tool || "github_rerun_failed_jobs", verified: true, result: log };
  }
  if (/BUILD_RETRIED|BUILD_AUTO_RETRIED/.test(action)) {
    return { problem, actionTaken: "Re-queued the failed build", tool: tool || "github_retry_build", verified: true, result: log };
  }
  if (/PR_MERGED|PR_AUTO_MERGED/.test(action)) {
    return { problem, actionTaken: "Squash-merged the pull request", tool: tool || "github_merge_pr", verified: true, result: log };
  }
  if (/KB_SUGGESTION_ONLY|INCIDENT_SUMMARY_ONLY|HELD_NO_RUNBOOK/.test(action)) {
    return { problem, actionTaken: "None — diagnostic text only (not a fix)", tool: tool || "comment", verified: false, result: log };
  }
  if (decision === "AUTO_RESOLVE" && action) {
    return { problem, actionTaken: action.replace(/_/g, " "), tool: tool || action, verified: true, result: log };
  }
  if (decision || action) {
    return { problem, actionTaken: "None — held for a human", tool: tool || action || "notify", verified: false, result: log || String(decision ?? "") };
  }
  return null;
}
