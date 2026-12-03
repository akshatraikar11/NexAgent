"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, type PipelineRunDetail, type TargetFaultKey, type TargetSiteSnapshot } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { ActionTakenBanner } from "@/components/ActionTakenBanner";
import { Input } from "@/components/ui/input";
import {
  Store,
  RefreshCw,
  RotateCcw,
  ShoppingCart,
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  GitMerge,
  Rocket,
  Ticket,
  Terminal,
  Play,
  ArrowRight,
  Cpu,
  Flame,
  Send,
} from "lucide-react";

const FAULT_SCENARIOS: Array<{
  key: TargetFaultKey;
  workflow: string;
  href: string;
  label: string;
  desc: string;
  tone: "danger" | "warn" | "info";
}> = [
  {
    key: "OUTAGE_DB_POOL",
    workflow: "INCIDENT_RESPONSE",
    href: "/incidents?target=true",
    label: "Crash Checkout DB Pool (503 Outage)",
    desc: "Exhausts PostgreSQL connections (100/100) so Customer Checkout returns HTTP 503.",
    tone: "danger",
  },
  {
    key: "TICKET_DNS_AUTH",
    workflow: "TICKET_TRIAGE",
    href: "/triage?target=true",
    label: "Break Customer SSO / DNS Cache",
    desc: "Degrades authSso DNS resolver (502 errors) & files customer ticket.",
    tone: "warn",
  },
  {
    key: "CI_FLAKY_TIMEOUT",
    workflow: "CI_TRIAGE",
    href: "/ci?target=true",
    label: "Trigger Flaky CI Timeout (RUN-701)",
    desc: "Fails checkout E2E workflow on transient Docker registry network timeout.",
    tone: "warn",
  },
  {
    key: "CI_REGRESSION",
    workflow: "CI_TRIAGE",
    href: "/ci?target=true",
    label: "Trigger Tax Calc Regression (RUN-702)",
    desc: "Injects deterministic AssertionError blocking PR #404 release.",
    tone: "danger",
  },
  {
    key: "DEPLOY_TRANSIENT",
    workflow: "BUILD_DEPLOY",
    href: "/build-deploy?target=true",
    label: "Fail Staging Deploy (BUILD-801)",
    desc: "Stalls staging rollout on container mirror 504 timeout (safe auto-retry).",
    tone: "warn",
  },
  {
    key: "DEPLOY_PROD_CONFIG",
    workflow: "BUILD_DEPLOY",
    href: "/build-deploy?target=true",
    label: "Break Prod Config Deploy (BUILD-802)",
    desc: "Deploys missing STRIPE_WEBHOOK_SECRET causing DEGRADED site warning.",
    tone: "danger",
  },
  {
    key: "PR_CLEAN_DOCS",
    workflow: "MERGEGATE",
    href: "/mergegate?target=true",
    label: "Open Clean Docs PR (#403)",
    desc: "Opens green docs PR targeting staging ready for MCP auto-merge.",
    tone: "info",
  },
  {
    key: "PR_MERGE_CONFLICT",
    workflow: "MERGEGATE",
    href: "/mergegate?target=true",
    label: "Open Conflicted Payments PR (#404)",
    desc: "Opens high-risk PR with merge conflict markers in payments/checkout.ts.",
    tone: "danger",
  },
  {
    key: "TICKET_BILLING_DISPUTE",
    workflow: "TICKET_TRIAGE",
    href: "/triage?target=true",
    label: "File $420 Billing Dispute Ticket",
    desc: "High-risk billing dispute escalated safely by CCEP until approved.",
    tone: "warn",
  },
];

export default function CustomerSitePage() {
  const [snapshot, setSnapshot] = useState<TargetSiteSnapshot | null>(null);
  const [mcpTools, setMcpTools] = useState<Array<{ name: string; description?: string }>>([]);
  const [activeTab, setActiveTab] = useState<"store" | "prs" | "ci" | "tickets">("store");
  const [promoCode, setPromoCode] = useState("WELCOME10");
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [lastCheckout, setLastCheckout] = useState<{ ok: boolean; httpStatus: number; message: string } | null>(null);

  // Live customer support form
  const [ticketTitle, setTicketTitle] = useState("Cannot sign into ShopPulse Portal — VPN DNS error");
  const [ticketDesc, setTicketDesc] = useState("Getting gateway timeout and stale DNS error after corporate VPN reconnect.");
  const [autoSolveTicket, setAutoSolveTicket] = useState(true);
  const [ticketBusy, setTicketBusy] = useState(false);

  // Operator inject / run state
  const [busyFault, setBusyFault] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<PipelineRunDetail | null>(null);
  const [pendingPayload, setPendingPayload] = useState<{
    faultKey: TargetFaultKey;
    workflow: string;
    href: string;
    summary: string;
    suggestedPayload: Record<string, unknown>;
  } | null>(null);
  const [solving, setSolving] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [showTools, setShowTools] = useState(false);

  const refreshState = useCallback(async () => {
    try {
      const snap = await api.target.status();
      setSnapshot(snap);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void refreshState();
    api.target
      .mcpTools()
      .then((res) => setMcpTools(res.tools ?? []))
      .catch(() => {});
  }, [refreshState]);

  async function watchRun(runId: string) {
    setSolving(true);
    try {
      for (let i = 0; i < 45; i++) {
        const run = await api.pipelines.get(runId);
        setActiveRun(run);
        if (run.status === "COMPLETED" || run.status === "FAILED") {
          break;
        }
        await new Promise((r) => setTimeout(r, 350));
      }
      await refreshState();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSolving(false);
    }
  }

  async function handleCheckout() {
    setCheckoutBusy(true);
    setErrorMsg("");
    try {
      const res = await api.target.checkout(promoCode || undefined);
      setLastCheckout(res);
      await refreshState();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setCheckoutBusy(false);
    }
  }

  async function handleSubmitTicket(e: React.FormEvent) {
    e.preventDefault();
    setTicketBusy(true);
    setErrorMsg("");
    try {
      const res = await api.target.submitTicket({
        title: ticketTitle,
        description: ticketDesc,
        category: "IT_SUPPORT",
        priority: "HIGH",
        autoTrigger: autoSolveTicket,
      });
      setSnapshot(res.snapshot);
      if (res.triggeredRunId) {
        await watchRun(res.triggeredRunId);
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setTicketBusy(false);
    }
  }

  async function handleInjectFault(
    scenario: (typeof FAULT_SCENARIOS)[number],
    autoTrigger: boolean
  ) {
    setBusyFault(scenario.key);
    setErrorMsg("");
    try {
      const res = await api.target.inject(scenario.key, autoTrigger);
      setSnapshot(res.snapshot);
      setPendingPayload({
        faultKey: scenario.key,
        workflow: scenario.workflow,
        href: scenario.href,
        summary: res.summary,
        suggestedPayload: res.suggestedPayload as unknown as Record<string, unknown>,
      });
      if (scenario.workflow === "MERGEGATE") setActiveTab("prs");
      else if (scenario.workflow === "CI_TRIAGE" || scenario.workflow === "BUILD_DEPLOY") setActiveTab("ci");
      else if (scenario.workflow === "TICKET_TRIAGE") setActiveTab("tickets");
      else setActiveTab("store");

      if (res.triggeredRunId) {
        await watchRun(res.triggeredRunId);
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyFault(null);
    }
  }

  async function handleSolvePendingNow() {
    if (!pendingPayload) return;
    setSolving(true);
    setErrorMsg("");
    try {
      const res = await api.pipelines.run(
        pendingPayload.suggestedPayload as unknown as Parameters<typeof api.pipelines.run>[0]
      );
      await watchRun(res.runId);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
      setSolving(false);
    }
  }

  async function handleReset() {
    setErrorMsg("");
    try {
      const res = await api.target.reset();
      setSnapshot(res.snapshot);
      setActiveRun(null);
      setPendingPayload(null);
      setLastCheckout(null);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  }

  const health = snapshot?.siteHealth ?? "HEALTHY";
  const healthBadgeClass =
    health === "OUTAGE_503"
      ? "bg-rose-600 text-white"
      : health === "DEGRADED"
        ? "bg-amber-500 text-white"
        : "bg-emerald-600 text-white";

  return (
    <div className="space-y-5 w-full">
      {/* Top Banner */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-indigo-700 font-semibold">
            <Cpu size={14} />
            <span>Live Target Website + @modelcontextprotocol/sdk Execution</span>
          </div>
          <h1 className="text-lg font-bold text-slate-900">
            ShopPulse Live Customer Website &amp; Incident Solver
          </h1>
          <p className="text-xs text-slate-600 max-w-3xl">
            Inject a real outage, CI/CD conflict, broken deploy, PR merge conflict, or customer ticket on the live ShopPulse storefront below — then click Run so NexAgent diagnoses it and fixes the actual target state through MCP tool calls.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshState()}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
          >
            <RefreshCw size={12} />
            Refresh State
          </button>
          <button
            type="button"
            onClick={() => void handleReset()}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
          >
            <RotateCcw size={12} />
            Reset Healthy Baseline
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800">
          {errorMsg}
        </div>
      )}

      {/* Dual-Pane Simulation Console */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT (7 Cols): Actual Running ShopPulse Customer Website */}
        <div className="xl:col-span-7 rounded-xl border border-slate-300 bg-white overflow-hidden shadow-sm">
          {/* Mock Browser Address Bar */}
          <div className="bg-slate-100 border-b border-slate-200 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-400" />
                <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-white border border-slate-200 text-xs font-mono text-slate-700">
                <Store size={12} className="text-indigo-600" />
                https://shoppulse.local/checkout
              </span>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                {snapshot?.deployedRelease.version ?? "v2.4.0"} ({snapshot?.deployedRelease.environment ?? "production"})
              </span>
              <span className={`px-2 py-0.5 rounded font-mono text-[11px] font-bold ${healthBadgeClass}`}>
                {health}
              </span>
            </div>
          </div>

          {/* Customer Site Live Status Banner if degraded/outage */}
          {health !== "HEALTHY" && (
            <div
              className={`px-4 py-2.5 text-xs flex items-center justify-between gap-2 ${
                health === "OUTAGE_503"
                  ? "bg-rose-600 text-white"
                  : "bg-amber-50 border-b border-amber-200 text-amber-950"
              }`}
            >
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle size={14} className="shrink-0" />
                <span>
                  {snapshot?.services.checkoutApi.status === "DOWN_503"
                    ? `CUSTOMER OUTAGE: ${snapshot.services.checkoutApi.lastError}`
                    : snapshot?.services.authSso.status === "DEGRADED"
                      ? `SSO / DNS DEGRADED: ${snapshot.services.authSso.lastError}`
                      : `DEPLOY WARNING: ${snapshot?.deployedRelease.lastError ?? "Production configuration error"}`}
                </span>
              </div>
              <span className="font-mono text-[10px] uppercase shrink-0">Live Failure</span>
            </div>
          )}

          {/* Live Service Telemetry Strip */}
          <div className="p-4 border-b border-slate-200 bg-slate-50/70 grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
            <div className="rounded-lg bg-white border border-slate-200 p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">checkoutApi</span>
                <span className={`font-mono font-bold text-[10px] px-1.5 py-0.5 rounded ${
                  snapshot?.services.checkoutApi.status === "UP"
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-rose-100 text-rose-800"
                }`}>
                  {snapshot?.services.checkoutApi.status ?? "UP"}
                </span>
              </div>
              <p className="font-mono text-[11px] text-slate-700 mt-1">
                DB Pool: {snapshot?.services.checkoutApi.dbPoolActive ?? 12}/{snapshot?.services.checkoutApi.dbPoolMax ?? 100} · {snapshot?.services.checkoutApi.latencyMs ?? 42}ms
              </p>
            </div>

            <div className="rounded-lg bg-white border border-slate-200 p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">authSso / DNS</span>
                <span className={`font-mono font-bold text-[10px] px-1.5 py-0.5 rounded ${
                  snapshot?.services.authSso.status === "UP"
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-amber-100 text-amber-900"
                }`}>
                  {snapshot?.services.authSso.status ?? "UP"}
                </span>
              </div>
              <p className="font-mono text-[11px] text-slate-700 mt-1">
                DNS: {snapshot?.services.authSso.dnsHealthy !== false ? "clean" : "FAILED"} · Cache: {snapshot?.services.authSso.cacheStale ? "stale" : "fresh"}
              </p>
            </div>

            <div className="rounded-lg bg-white border border-slate-200 p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Release Deploy</span>
                <span className={`font-mono font-bold text-[10px] px-1.5 py-0.5 rounded ${
                  snapshot?.deployedRelease.deployStatus === "healthy"
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-rose-100 text-rose-800"
                }`}>
                  {snapshot?.deployedRelease.deployStatus ?? "healthy"}
                </span>
              </div>
              <p className="font-mono text-[11px] text-slate-700 mt-1 truncate">
                {snapshot?.deployedRelease.releaseNotes ?? "Baseline release"}
              </p>
            </div>
          </div>

          {/* Storefront Tabs */}
          <div className="px-4 pt-3 border-b border-slate-200 flex flex-wrap gap-2 text-xs">
            {[
              { id: "store" as const, label: "Customer Checkout & Live Test" },
              { id: "prs" as const, label: `PRs & Merge Conflicts (${snapshot?.pullRequests.length ?? 0})` },
              { id: "ci" as const, label: `CI/CD Builds (${(snapshot?.ciRuns.length ?? 0) + (snapshot?.builds.length ?? 0)})` },
              { id: "tickets" as const, label: `Helpdesk Tickets (${snapshot?.tickets.length ?? 0})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`px-3 py-2 border-b-2 font-medium transition-colors cursor-pointer ${
                  activeTab === t.id
                    ? "border-slate-900 text-slate-900"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="p-4 space-y-4">
            {activeTab === "store" && (
              <div className="space-y-4">
                <div className="rounded-xl border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50/40">
                  <div className="space-y-1">
                    <Badge variant="outline" className="font-mono text-[10px]">Live Storefront Endpoint Test</Badge>
                    <h3 className="text-sm font-bold text-slate-900">
                      ShopPulse Pro Plan Order ($149.00)
                    </h3>
                    <p className="text-xs text-slate-600">
                      Sends an authentic <code className="font-mono">POST /target/checkout</code> request to test if customers can actually check out right now.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Input
                      value={promoCode}
                      onChange={(e) => setPromoCode(e.target.value)}
                      placeholder="Promo code"
                      className="h-9 w-28 text-xs"
                    />
                    <button
                      type="button"
                      disabled={checkoutBusy}
                      onClick={() => void handleCheckout()}
                      className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                    >
                      <ShoppingCart size={13} />
                      {checkoutBusy ? "Submitting..." : "Try Checkout Now"}
                    </button>
                  </div>
                </div>

                {lastCheckout && (
                  <div
                    className={`rounded-lg border p-3 text-xs flex items-center justify-between gap-2 ${
                      lastCheckout.ok
                        ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                        : "bg-rose-50 border-rose-200 text-rose-900"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      {lastCheckout.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                      <span>
                        <strong>HTTP {lastCheckout.httpStatus}</strong> — {lastCheckout.message}
                      </span>
                    </div>
                  </div>
                )}

                {snapshot && snapshot.incidents.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold text-slate-800">Active Customer Site Alerts</h4>
                    {snapshot.incidents.map((inc) => (
                      <div key={inc.alertId} className="rounded-lg border border-slate-200 p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-bold text-slate-900">
                            {inc.alertId} · {inc.title}
                          </span>
                          <Badge variant={inc.status === "RESOLVED" ? "success" : inc.status === "ESCALATED" ? "warning" : "destructive"}>
                            {inc.status}
                          </Badge>
                        </div>
                        <p className="text-slate-600">{inc.description}</p>
                        {inc.resolutionSummary && (
                          <p className="text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-2 py-1 font-medium">
                            Resolution: {inc.resolutionSummary}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {snapshot && snapshot.checkoutLog.length > 0 && (
                  <div className="space-y-1.5">
                    <h4 className="text-xs font-semibold text-slate-700">Live Checkout HTTP Traffic Log</h4>
                    <div className="space-y-1 max-h-40 overflow-y-auto">
                      {snapshot.checkoutLog.map((evt) => (
                        <div key={evt.id} className="flex items-center justify-between text-[11px] font-mono bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5">
                          <span className={evt.httpStatus === 200 ? "text-emerald-700 font-bold" : "text-rose-700 font-bold"}>
                            HTTP {evt.httpStatus}
                          </span>
                          <span className="text-slate-700 truncate mx-2 flex-1">{evt.message}</span>
                          <span className="text-slate-400">{evt.latencyMs}ms</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeTab === "prs" && (
              <div className="space-y-3">
                {snapshot?.pullRequests.map((p) => (
                  <div key={p.prNumber} className="rounded-lg border border-slate-200 p-3 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        <GitMerge size={12} className="inline mr-1 text-indigo-600" />
                        PR #{p.prNumber}: {p.title}
                      </span>
                      <div className="flex items-center gap-1.5 font-mono text-[10px]">
                        <Badge variant={p.status === "MERGED" ? "success" : p.status === "BLOCKED" ? "destructive" : "outline"}>
                          {p.status}
                        </Badge>
                        {p.hasMergeConflict && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 font-bold">
                            MERGE CONFLICT
                          </span>
                        )}
                      </div>
                    </div>
                    <p className="text-slate-600 font-mono text-[11px]">
                      {p.branch} → {p.baseBranch} · CI: {p.ciStatus} · Modules: {p.touchedModules.join(", ")}
                    </p>
                    <pre className="font-mono text-[11px] bg-slate-50 border border-slate-200 rounded p-2 whitespace-pre-wrap overflow-x-auto text-slate-800">
                      {p.diffPreview}
                    </pre>
                    {p.comments.length > 0 && (
                      <div className="space-y-1">
                        {p.comments.map((c, idx) => (
                          <p key={idx} className="text-[11px] bg-blue-50 border border-blue-200 text-blue-950 rounded px-2.5 py-1">
                            {c}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {activeTab === "ci" && (
              <div className="space-y-3 text-xs">
                <div className="space-y-2">
                  <h4 className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <GitBranch size={13} /> CI Workflow Runs
                  </h4>
                  {snapshot?.ciRuns.map((r) => (
                    <div key={r.runId} className="rounded-lg border border-slate-200 p-2.5 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-slate-900">
                          {r.runId} — {r.workflowName} ({r.branch})
                        </span>
                        <Badge variant={r.conclusion === "success" ? "success" : "destructive"}>
                          {r.conclusion.toUpperCase()}
                        </Badge>
                      </div>
                      <p className="text-slate-600 font-mono text-[11px]">{r.errorLogs}</p>
                    </div>
                  ))}
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-100">
                  <h4 className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <Rocket size={13} /> Build &amp; Deploy Pipeline
                  </h4>
                  {snapshot?.builds.map((b) => (
                    <div key={b.buildId} className="rounded-lg border border-slate-200 p-2.5 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-slate-900">
                          {b.buildId} — {b.workflow} [{b.environment}]
                        </span>
                        <Badge variant={b.status === "success" ? "success" : "destructive"}>
                          {b.status.toUpperCase()}
                        </Badge>
                      </div>
                      <p className="text-slate-600 font-mono text-[11px]">{b.errorMessage}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {activeTab === "tickets" && (
              <div className="space-y-4 text-xs">
                <form onSubmit={handleSubmitTicket} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <Ticket size={13} className="text-emerald-600" />
                      Customer Helpdesk Portal Form
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoSolveTicket}
                        onChange={(e) => setAutoSolveTicket(e.target.checked)}
                      />
                      Auto-solve via NexAgent MCP on submit
                    </label>
                  </div>
                  <Input
                    value={ticketTitle}
                    onChange={(e) => setTicketTitle(e.target.value)}
                    placeholder="Describe customer issue..."
                    className="h-8 text-xs bg-white"
                  />
                  <Input
                    value={ticketDesc}
                    onChange={(e) => setTicketDesc(e.target.value)}
                    placeholder="Symptoms / error code..."
                    className="h-8 text-xs bg-white"
                  />
                  <button
                    type="submit"
                    disabled={ticketBusy || solving}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Send size={11} />
                    {ticketBusy ? "Submitting..." : "Submit Live Ticket"}
                  </button>
                </form>

                <div className="space-y-2">
                  {snapshot?.tickets.length === 0 && (
                    <p className="text-slate-500">No open customer tickets yet. Submit one above or inject a fault on the right.</p>
                  )}
                  {snapshot?.tickets.map((t) => (
                    <div key={t.key} className="rounded-lg border border-slate-200 p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-slate-900">
                          {t.key}: {t.title}
                        </span>
                        <Badge variant={t.status === "RESOLVED" ? "success" : t.status === "ESCALATED" ? "warning" : "outline"}>
                          {t.status}
                        </Badge>
                      </div>
                      <p className="text-slate-600">{t.description}</p>
                      {t.resolutionNotes.map((note, idx) => (
                        <p key={idx} className="text-[11px] bg-emerald-50 border border-emerald-200 text-emerald-950 rounded px-2 py-1">
                          {note}
                        </p>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT (5 Cols): Real-Time Fault Injector + Inline MCP Solver + MCP Trace */}
        <div className="xl:col-span-5 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Flame size={13} className="text-rose-600" />
                Step 1: Trigger Real Incident / CI-CD Conflict
              </span>
            </div>

            <div className="space-y-2">
              {FAULT_SCENARIOS.map((sc) => (
                <div key={sc.key} className="rounded-lg border border-slate-200 p-2.5 flex flex-col gap-2 bg-slate-50/40">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-slate-900">{sc.label}</p>
                      <p className="text-[11px] text-slate-600 leading-snug">{sc.desc}</p>
                    </div>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600 shrink-0">
                      {sc.workflow}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={busyFault === sc.key || solving}
                      onClick={() => void handleInjectFault(sc, false)}
                      className="h-7 px-2.5 rounded-md border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 text-[11px] font-semibold cursor-pointer"
                    >
                      Break Site Only
                    </button>
                    <button
                      type="button"
                      disabled={busyFault === sc.key || solving}
                      onClick={() => void handleInjectFault(sc, true)}
                      className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      <Play size={10} />
                      Break + Solve via NexAgent MCP
                    </button>
                    <Link
                      href={sc.href}
                      className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-medium"
                    >
                      Workflow Page
                      <ArrowRight size={10} />
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {pendingPayload && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-indigo-950">Active Fault Queued</span>
                <span className="font-mono text-[10px] text-indigo-700">{pendingPayload.workflow}</span>
              </div>
              <p className="text-xs text-indigo-900">{pendingPayload.summary}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={solving}
                  onClick={() => void handleSolvePendingNow()}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                >
                  <Play size={12} />
                  {solving ? "Solving via MCP..." : "Solve Issue on Customer Site Now"}
                </button>
                <Link
                  href={pendingPayload.href}
                  className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-white border border-indigo-200 text-indigo-900 text-xs font-medium"
                >
                  Open in Pipeline
                  <ArrowRight size={12} />
                </Link>
              </div>
            </div>
          )}

          {activeRun && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">Last NexAgent Run ({activeRun.type})</span>
                <Badge variant={activeRun.status === "COMPLETED" ? "success" : "outline"}>{activeRun.status}</Badge>
              </div>
              <ActionTakenBanner
                decision={activeRun.decision}
                stepResults={activeRun.stepResults}
                problem={String(
                  (activeRun.stepResults?.fetch_ticket as { title?: string } | undefined)?.title ??
                    (activeRun.stepResults?.parse_alert as { title?: string } | undefined)?.title ??
                    activeRun.type
                )}
              />
              <div className="space-y-1">
                {(activeRun.stepLogs ?? []).map((st) => (
                  <div key={st.id} className="flex items-center justify-between font-mono text-[11px] bg-slate-50 border border-slate-200 rounded px-2 py-1">
                    <span>{st.stepName}</span>
                    <span className={st.status === "COMPLETED" ? "text-emerald-700 font-bold" : "text-slate-600"}>
                      {st.status}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Link
                  href={`${FAULT_SCENARIOS.find((f) => f.workflow === activeRun.type)?.href.split("?")[0] ?? "/triage"}?runId=${encodeURIComponent(activeRun.id)}`}
                  className="text-blue-600 hover:underline font-medium"
                >
                  Inspect Full Run Trace →
                </Link>
                <Link href="/approvals" className="text-amber-700 hover:underline font-medium">
                  If escalated, Approve in Approvals →
                </Link>
              </div>
            </div>
          )}

          {/* Real MCP Action Execution Trace */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Terminal size={13} className="text-indigo-600" />
                Live MCP Tool Execution Log ({snapshot?.mcpActionLog.length ?? 0})
              </span>
              <button
                type="button"
                onClick={() => setShowTools((v) => !v)}
                className="text-[11px] text-indigo-700 hover:underline font-medium cursor-pointer"
              >
                {showTools ? "Hide" : `${mcpTools.length} MCP Tools`}
              </button>
            </div>

            {showTools && mcpTools.length > 0 && (
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 space-y-1 max-h-40 overflow-y-auto">
                {mcpTools.map((t) => (
                  <div key={t.name} className="text-[11px]">
                    <span className="font-mono font-semibold text-indigo-800">{t.name}</span>
                    {t.description && <span className="text-slate-600"> — {t.description}</span>}
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2 max-h-64 overflow-y-auto">
              {(snapshot?.mcpActionLog ?? []).length === 0 ? (
                <p className="text-xs text-slate-500">
                  No MCP calls executed yet. Trigger any fault and run NexAgent to observe real <code className="font-mono">@modelcontextprotocol/sdk</code> JSON-RPC calls.
                </p>
              ) : (
                snapshot?.mcpActionLog.map((entry) => (
                  <div key={entry.id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 text-[11px] space-y-1">
                    <div className="flex items-center justify-between gap-2 font-mono">
                      <span className="font-bold text-indigo-800">{entry.toolName}</span>
                      <span className="text-slate-500">{entry.durationMs}ms</span>
                    </div>
                    <div className="font-mono text-[10px] text-slate-600">
                      Site Health: {entry.siteHealthBefore} → <strong className={entry.siteHealthAfter === "HEALTHY" ? "text-emerald-700" : "text-slate-900"}>{entry.siteHealthAfter}</strong>
                    </div>
                    <p className="font-mono text-[10px] text-slate-700 break-all">{entry.outcome}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
