"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, type TargetFaultKey, type TargetSiteSnapshot } from "@/lib/api";
import { Store, RefreshCw, Flame, ExternalLink, AlertCircle } from "lucide-react";

type SupportedWorkflow =
  | "TICKET_TRIAGE"
  | "INCIDENT_RESPONSE"
  | "CI_TRIAGE"
  | "BUILD_DEPLOY"
  | "MERGEGATE";

const WORKFLOW_FAULTS: Record<
  SupportedWorkflow,
  Array<{ key: TargetFaultKey; label: string }>
> = {
  TICKET_TRIAGE: [
    { key: "TICKET_DNS_AUTH", label: "Break SSO / DNS & File Ticket" },
    { key: "TICKET_BILLING_DISPUTE", label: "File $420 Billing Dispute" },
  ],
  INCIDENT_RESPONSE: [
    { key: "OUTAGE_DB_POOL", label: "Crash Checkout DB Pool (503)" },
  ],
  CI_TRIAGE: [
    { key: "CI_FLAKY_TIMEOUT", label: "Fail CI (Flaky ETIMEDOUT)" },
    { key: "CI_REGRESSION", label: "Fail CI (Tax Regression)" },
  ],
  BUILD_DEPLOY: [
    { key: "DEPLOY_TRANSIENT", label: "Fail Staging Deploy (504)" },
    { key: "DEPLOY_PROD_CONFIG", label: "Break Prod Config Deploy" },
  ],
  MERGEGATE: [
    { key: "PR_CLEAN_DOCS", label: "Open Clean Docs PR (#403)" },
    { key: "PR_MERGE_CONFLICT", label: "Open Conflicted Payments PR (#404)" },
  ],
};

export interface LiveTargetSelection {
  refId: string;
  title: string;
  description: string;
  actionType?: string;
  extra?: Record<string, unknown>;
}

interface LiveTargetCustomerPanelProps {
  pipelineType: SupportedWorkflow;
  disabled?: boolean;
  selectedRefId: string;
  onSelect: (selection: LiveTargetSelection, snapshot: TargetSiteSnapshot) => void;
}

function pickDefaultSelection(
  pipelineType: SupportedWorkflow,
  snap: TargetSiteSnapshot
): LiveTargetSelection | null {
  switch (pipelineType) {
    case "TICKET_TRIAGE": {
      const t = snap.tickets.find((x) => x.status === "OPEN") ?? snap.tickets[0];
      if (!t) return null;
      return {
        refId: t.key,
        title: t.title,
        description: t.description,
        actionType: t.category === "BILLING" ? "jira_comment" : "slack_notification",
        extra: { category: t.category, ticketId: t.key, status: t.status },
      };
    }
    case "INCIDENT_RESPONSE": {
      const inc = snap.incidents.find((x) => x.status === "FIRING") ?? snap.incidents[0];
      if (!inc) return null;
      return {
        refId: inc.alertId,
        title: inc.title,
        description: inc.description,
        actionType: inc.environment === "production" ? "prod_deploy" : "slack_notification",
        extra: {
          alertId: inc.alertId,
          severity: inc.severity,
          service: inc.service,
          environment: inc.environment,
          errorCount: inc.errorCount,
          status: inc.status,
        },
      };
    }
    case "CI_TRIAGE": {
      const run = snap.ciRuns.find((x) => x.conclusion === "failure") ?? snap.ciRuns[0];
      if (!run) return null;
      return {
        refId: run.runId,
        title: `CI Triage: ${run.runId} on ${run.branch}`,
        description: `${run.workflowName}: ${run.errorLogs}`,
        extra: { ciRunId: run.runId, branch: run.branch, conclusion: run.conclusion, run },
      };
    }
    case "BUILD_DEPLOY": {
      const b = snap.builds.find((x) => x.status === "failure") ?? snap.builds[0];
      if (!b) return null;
      return {
        refId: b.buildId,
        title: `Build/Deploy: ${b.buildId}`,
        description: `${b.workflow} [${b.environment}]: ${b.errorMessage}`,
        actionType: b.environment === "production" ? "prod_deploy" : "status_change",
        extra: { buildId: b.buildId, workflow: b.workflow, branch: b.branch, build: b },
      };
    }
    case "MERGEGATE": {
      const p = snap.pullRequests.find((x) => x.status === "OPEN") ?? snap.pullRequests[0];
      if (!p) return null;
      return {
        refId: String(p.prNumber),
        title: `MergeGate PR #${p.prNumber}: ${p.title}`,
        description: p.description,
        extra: { prNumber: p.prNumber, branch: p.branch, pr: p },
      };
    }
  }
}

export function LiveTargetCustomerPanel({
  pipelineType,
  disabled = false,
  selectedRefId,
  onSelect,
}: LiveTargetCustomerPanelProps) {
  const [snapshot, setSnapshot] = useState<TargetSiteSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [injecting, setInjecting] = useState<string | null>(null);
  const [error, setError] = useState("");

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const snap = await api.target.status();
      setSnapshot(snap);
      const picked = pickDefaultSelection(pipelineType, snap);
      if (picked) onSelect(picked, snap);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pipelineType]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  async function handleInject(faultKey: TargetFaultKey) {
    setInjecting(faultKey);
    setError("");
    try {
      const res = await api.target.inject(faultKey, false);
      setSnapshot(res.snapshot);
      const picked = pickDefaultSelection(pipelineType, res.snapshot);
      if (picked) onSelect(picked, res.snapshot);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setInjecting(null);
    }
  }

  const health = snapshot?.siteHealth ?? "HEALTHY";
  const healthBadge =
    health === "OUTAGE_503"
      ? "bg-rose-600 text-white"
      : health === "DEGRADED"
        ? "bg-amber-500 text-white"
        : "bg-emerald-600 text-white";

  const cards: Array<{ refId: string; badge: string; title: string; meta: string; selection: LiveTargetSelection }> = [];
  if (snapshot) {
    if (pipelineType === "TICKET_TRIAGE") {
      for (const t of snapshot.tickets) {
        cards.push({
          refId: t.key,
          badge: `${t.key} (${t.status})`,
          title: t.title,
          meta: `${t.category} · ${t.priority}`,
          selection: {
            refId: t.key,
            title: t.title,
            description: t.description,
            actionType: t.category === "BILLING" ? "jira_comment" : "slack_notification",
            extra: { category: t.category, ticketId: t.key, status: t.status },
          },
        });
      }
    } else if (pipelineType === "INCIDENT_RESPONSE") {
      for (const i of snapshot.incidents) {
        cards.push({
          refId: i.alertId,
          badge: `${i.alertId} (${i.status})`,
          title: i.title,
          meta: `${i.severity} · ${i.service} · ${i.environment}`,
          selection: {
            refId: i.alertId,
            title: i.title,
            description: i.description,
            actionType: i.environment === "production" ? "prod_deploy" : "slack_notification",
            extra: {
              alertId: i.alertId,
              severity: i.severity,
              service: i.service,
              environment: i.environment,
              errorCount: i.errorCount,
            },
          },
        });
      }
    } else if (pipelineType === "CI_TRIAGE") {
      for (const r of snapshot.ciRuns) {
        cards.push({
          refId: r.runId,
          badge: `${r.runId} (${r.conclusion.toUpperCase()})`,
          title: `${r.workflowName} (${r.branch})`,
          meta: r.errorLogs,
          selection: {
            refId: r.runId,
            title: `CI Triage: ${r.runId} on ${r.branch}`,
            description: `${r.workflowName}: ${r.errorLogs}`,
            extra: { ciRunId: r.runId, branch: r.branch, run: r },
          },
        });
      }
    } else if (pipelineType === "BUILD_DEPLOY") {
      for (const b of snapshot.builds) {
        cards.push({
          refId: b.buildId,
          badge: `${b.buildId} (${b.status.toUpperCase()})`,
          title: `${b.workflow} [${b.environment}]`,
          meta: b.errorMessage,
          selection: {
            refId: b.buildId,
            title: `Build/Deploy: ${b.buildId}`,
            description: `${b.workflow} [${b.environment}]: ${b.errorMessage}`,
            actionType: b.environment === "production" ? "prod_deploy" : "status_change",
            extra: { buildId: b.buildId, workflow: b.workflow, branch: b.branch, build: b },
          },
        });
      }
    } else if (pipelineType === "MERGEGATE") {
      for (const p of snapshot.pullRequests) {
        cards.push({
          refId: String(p.prNumber),
          badge: `PR #${p.prNumber} (${p.status}${p.hasMergeConflict ? " · CONFLICT" : ""})`,
          title: p.title,
          meta: `${p.branch} -> ${p.baseBranch} · CI ${p.ciStatus}`,
          selection: {
            refId: String(p.prNumber),
            title: `MergeGate PR #${p.prNumber}: ${p.title}`,
            description: p.description,
            extra: { prNumber: p.prNumber, branch: p.branch, pr: p },
          },
        });
      }
    }
  }

  return (
    <div className="space-y-3 p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/40">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-950">
            <Store size={13} className="text-emerald-700" />
            ShopPulse Live Customer Website Target (MCP)
          </span>
          <span className={`px-2 py-0.5 rounded font-mono text-[10px] font-bold ${healthBadge}`}>
            {health}
          </span>
          {snapshot && (
            <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-white border border-emerald-200 text-slate-700">
              {snapshot.deployedRelease.version}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={disabled || loading}
            onClick={() => void loadSnapshot()}
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-white hover:bg-slate-50 border border-emerald-200 text-emerald-900 text-[11px] font-medium cursor-pointer"
          >
            <RefreshCw size={11} className={loading ? "animate-spin" : ""} />
            Sync State
          </button>
          <Link
            href="/customer-site"
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold"
          >
            Open Customer Storefront
            <ExternalLink size={11} />
          </Link>
        </div>
      </div>

      {/* Inject live fault buttons for this workflow */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-emerald-950 flex items-center gap-1 mr-1">
          <Flame size={11} className="text-rose-600" />
          Break Customer Target Now:
        </span>
        {WORKFLOW_FAULTS[pipelineType].map((f) => (
          <button
            key={f.key}
            type="button"
            disabled={disabled || injecting === f.key}
            onClick={() => void handleInject(f.key)}
            className="h-7 px-2.5 rounded-md border border-rose-200 bg-white hover:bg-rose-50 text-rose-800 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
          >
            {injecting === f.key ? "Injecting..." : f.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
          <AlertCircle size={13} />
          <span>{error}</span>
        </div>
      )}

      {cards.length === 0 ? (
        <p className="text-xs text-slate-600 bg-white border border-emerald-200 rounded-lg px-3 py-2">
          No open target fault yet for this workflow — click a &quot;Break Customer Target Now&quot; button above to simulate a live failure on ShopPulse, then click Run!
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {cards.map((c) => {
            const active = selectedRefId === c.refId;
            return (
              <button
                key={c.refId}
                type="button"
                disabled={disabled}
                onClick={() => snapshot && onSelect(c.selection, snapshot)}
                className={`rounded-lg p-2.5 border text-left transition-colors cursor-pointer ${
                  active
                    ? "border-emerald-600 bg-white ring-1 ring-emerald-600"
                    : "border-emerald-200/80 bg-white/85 hover:bg-white"
                }`}
              >
                <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900">
                  {c.badge}
                </span>
                <p className="text-xs font-medium text-slate-900 mt-1 line-clamp-1">{c.title}</p>
                <p className="text-[11px] font-mono text-slate-500 mt-0.5 truncate">{c.meta}</p>
              </button>
            );
          })}
        </div>
      )}

      <p className="text-[11px] text-emerald-900/90">
        Clicking <strong>Run Pipeline</strong> reads this target state and repairs or blocks it live via{" "}
        <code className="font-mono">@modelcontextprotocol/sdk</code> — verify the live repair inside{" "}
        <Link href="/customer-site" className="underline font-semibold">ShopPulse Customer Storefront</Link>.
      </p>
    </div>
  );
}
