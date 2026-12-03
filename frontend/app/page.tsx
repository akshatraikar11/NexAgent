"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardSpotlight } from "@/components/ui/card-spotlight";
import { HeroSplineSection } from "@/components/HeroSplineSection";
import {
  TextRevealCard,
  TextRevealCardTitle,
  TextRevealCardDescription,
} from "@/components/ui/text-reveal-card";
import { api, type Decision, type Settings, type HealthStatus, type SLASummary, type AlertGroup } from "@/lib/api";
import {
  Cpu, Terminal, Layers, Play,
  Ticket, AlertTriangle, GitBranch, Rocket, GitMerge, BookOpen,
  ArrowRight, ChevronDown, ClipboardList, Clock, Link2, Settings as SettingsIcon
} from "lucide-react";

function timeAgo(date: string) {
  const seconds = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export default function OverviewPage() {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [slaSummary, setSlaSummary] = useState<SLASummary | null>(null);
  const [openAlertGroups, setOpenAlertGroups] = useState(0);
  const [error, setError] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);

  function loadAll() {
    setIsRefreshing(true);
    Promise.all([
      api.health().catch(() => null),
      api.decisions.list().catch(() => []),
      api.settings.get().catch(() => null),
      api.sla.summary().catch(() => null),
      api.correlation.groups().catch(() => [] as AlertGroup[]),
    ])
      .then(([h, d, s, sla, groups]) => {
        setHealth(h);
        setDecisions(d as Decision[]);
        setSettings(s);
        setSlaSummary(sla);
        setOpenAlertGroups(Array.isArray(groups) ? groups.filter((g) => g.status === "OPEN").length : 0);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setIsRefreshing(false));
  }

  useEffect(() => {
    loadAll();
  }, []);

  const autoResolved = decisions.filter((d) => d.decision === "AUTO_RESOLVE").length;
  const escalatedCount = decisions.length - autoResolved;
  const pendingApprovals = decisions.filter(
    (d) =>
      (d.decision === "ESCALATE" || d.decision === "AUTO_RESOLVE_FAILED_VERIFICATION") &&
      (!d.humanOverrides || d.humanOverrides.length === 0)
  ).length;
  const totalCount = decisions.length;
  const autoRate = decisions.length
    ? ((autoResolved / decisions.length) * 100).toFixed(1) + "%"
    : "—";
  const avgCCEP = decisions.length
    ? (decisions.reduce((s, d) => s + d.ccepScore, 0) / decisions.length).toFixed(3)
    : "—";
  const activeThreshold = settings?.ccepThreshold ?? 0.32;
  const modeLabel = health
    ? health.mockMode
      ? "MOCK"
      : health.executionMode === "shadow"
        ? "SHADOW"
        : "AUTO"
    : "LIVE";

  return (
      <div className="space-y-6 w-full">
        {error && (
          <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-sm text-rose-700 animate-fade-in flex items-center justify-between">
            <span>{error}</span>
            <button onClick={loadAll} className="text-xs underline hover:text-rose-900">Retry</button>
          </div>
        )}

        {/* Next.js Command Search + Live Telemetry Header */}
        <HeroSplineSection
          activeDecisionsCount={totalCount}
          autoRate={autoRate}
          escalatedCount={escalatedCount}
          threshold={activeThreshold}
          modeLabel={modeLabel}
          isLive={Boolean(health)}
          decisions={decisions}
          onRefresh={loadAll}
          isRefreshing={isRefreshing}
        />

        {/* Aceternity Text Reveal: Naive LLM vs Calibrated CCEP Policy */}
        <TextRevealCard
          text="Opaque Single-Prompt LLM Confidence (< 0.70)"
          revealText={`4-Signal CCEP Risk Gate: Score < θ (${activeThreshold.toFixed(2)})`}
        >
          <TextRevealCardTitle>
            Slide across to compare Naive Automation vs. CCEP Policy
          </TextRevealCardTitle>
          <TextRevealCardDescription>
            Standard AI bots rely on uncalibrated model guesses alone. NexAgent fuses LLM uncertainty (w1), category history (w2), guardrails (w3), and reversibility (w4) before touching production systems.
          </TextRevealCardDescription>
        </TextRevealCard>

        {/* Primary KPI Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 stagger-in">
          {/* Total Decisions */}
          <CardSpotlight className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600">Total Decisions</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                LIVE
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-bold text-slate-900 tracking-tight tabular-nums">
                {totalCount > 0 ? totalCount.toLocaleString() : "—"}
              </p>
              <span className="text-[10px] font-mono text-slate-600">ALL TIME</span>
            </div>
            <p className="text-[11px] text-slate-600 font-mono">
              {totalCount === 0 ? "Run a pipeline to see live data" : `${autoResolved} auto-resolved · ${totalCount - autoResolved} escalated`}
            </p>
          </CardSpotlight>

          {/* Auto-Resolve Rate */}
          <CardSpotlight className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600">Auto-Resolve Rate</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                LIVE
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-bold text-emerald-700 tracking-tight tabular-nums">
                {autoRate}
              </p>
              <span className="text-[10px] font-mono text-slate-600 tabular-nums">θ = {settings?.ccepThreshold ?? "0.32"}</span>
            </div>
            <p className="text-[11px] text-slate-600 font-mono">
              {totalCount === 0 ? "No decisions yet" : "Score < threshold → auto-resolve"}
            </p>
          </CardSpotlight>

          {/* Avg CCEP Score */}
          <CardSpotlight className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600">Avg CCEP Score</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                LIVE
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-bold text-slate-900 tracking-tight tabular-nums">
                {avgCCEP}
              </p>
              <span className="text-[10px] font-mono text-slate-600 tabular-nums">ESCALATE ≥ {settings?.ccepThreshold ?? "0.32"}</span>
            </div>
            <p className="text-[11px] text-slate-600 font-mono">
              {totalCount === 0 ? "No decisions yet" : "Higher score = higher risk"}
            </p>
          </CardSpotlight>

          {/* Pipelines */}
          <CardSpotlight className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600">Active Pipelines</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                6 WORKFLOWS
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-bold text-blue-600 tracking-tight tabular-nums">
                6
              </p>
              <span className="text-[10px] font-mono text-slate-600">COVERAGE</span>
            </div>
            <p className="text-[11px] text-slate-600 font-mono">
              Triage · Incident · KB · CI · Build · MergeGate
            </p>
          </CardSpotlight>
        </div>

        {/* Middle Section: Interactive Visual AI Pipeline + Live Incident Feed */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Interactive AI Decision Pipeline (2 Cols) */}
          <div className="lg:col-span-2 light-card rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-slate-100 text-slate-900 border border-slate-200">
                  <Layers size={16} />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-slate-900">Interactive AI Decision Pipeline</h3>
                  <p className="text-xs text-slate-600">Signal ingestion, multi-agent consensus, and automated execution</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/customer-site"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-700 text-white transition-colors"
                >
                  Live Customer App (MCP)
                  <ArrowRight size={11} />
                </Link>
                <Link
                  href="/workflows"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 transition-colors"
                >
                  Value Stream Map
                  <ArrowRight size={11} />
                </Link>
                <span className="px-2.5 py-1 rounded-full text-[10px] font-mono font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  ACTIVE MESH
                </span>
              </div>
            </div>

            {/* Topology Pipeline Map */}
            <div className="rounded-lg p-5 bg-slate-50 border border-slate-200 overflow-x-auto">
              <div className="min-w-[600px] grid grid-cols-4 gap-4">
                {/* 1. Ingestion (real connectors only) */}
                <div className="space-y-2.5">
                  <div className="text-[10px] font-mono uppercase text-slate-600 font-semibold tracking-wider">
                    1. Sources
                  </div>
                  <div className="space-y-1.5">
                    {[
                      { label: "Jira", href: "/triage" },
                      { label: "Slack", href: "/settings" },
                      { label: "GitHub", href: "/mergegate" },
                      { label: "Sentry", href: "/incidents" },
                      { label: "PagerDuty", href: "/incidents" },
                      { label: "MCP", href: "/settings" },
                    ].map((src) => (
                      <Link
                        key={src.label}
                        href={src.href}
                        className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-blue-400 hover:text-blue-700 transition-colors text-xs font-mono text-slate-800 flex items-center justify-between"
                      >
                        <span>{src.label}</span>
                        <span className="size-1.5 rounded-full bg-blue-600" />
                      </Link>
                    ))}
                  </div>
                </div>

                {/* 2. Multi-Agent */}
                <div className="space-y-2.5">
                  <div className="text-[10px] font-mono uppercase text-slate-600 font-semibold tracking-wider">
                    2. Multi-Agent
                  </div>
                  <div className="space-y-1.5">
                    <Link href="/triage" className="block p-2.5 rounded-lg bg-white border border-slate-200 hover:border-blue-400 transition-colors text-xs font-mono space-y-1">
                      <div className="flex justify-between text-slate-900 font-semibold">
                        <span>Gemini Flash</span>
                        <span className="text-blue-600">LLM-1</span>
                      </div>
                      <p className="text-[10px] text-slate-600">Root-cause inference</p>
                    </Link>
                    <Link href="/triage" className="block p-2.5 rounded-lg bg-white border border-slate-200 hover:border-blue-400 transition-colors text-xs font-mono space-y-1">
                      <div className="flex justify-between text-slate-900 font-semibold">
                        <span>Groq Llama-3</span>
                        <span className="text-blue-600">LLM-2</span>
                      </div>
                      <p className="text-[10px] text-slate-600">Consensus validation</p>
                    </Link>
                    <Link href="/ccep" className="block p-2 rounded-lg bg-slate-100 border border-slate-200 hover:border-blue-400 transition-colors text-[10px] font-mono text-slate-600 text-center font-medium">
                      Cosine Similarity Gate
                    </Link>
                  </div>
                </div>

                {/* 3. CCEP Engine */}
                <div className="space-y-2.5">
                  <div className="text-[10px] font-mono uppercase text-slate-600 font-semibold tracking-wider">
                    3. CCEP Engine
                  </div>
                  <div className="space-y-1.5">
                    <Link href="/ccep" className="block p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 hover:border-emerald-400 transition-colors text-xs font-mono">
                      <span className="text-emerald-800 font-semibold block">Score &lt; θ ({activeThreshold.toFixed(2)})</span>
                      <span className="text-[10px] text-emerald-700">→ AUTO_RESOLVE only after verified action</span>
                    </Link>
                    <Link href="/approvals" className="block p-2.5 rounded-lg bg-rose-50 border border-rose-200 hover:border-rose-400 transition-colors text-xs font-mono">
                      <span className="text-rose-800 font-semibold block">Score ≥ θ ({activeThreshold.toFixed(2)})</span>
                      <span className="text-[10px] text-rose-700">→ ESCALATE to human</span>
                    </Link>
                    <Link href="/settings" className="block p-2.5 rounded-lg bg-amber-50 border border-amber-200 hover:border-amber-400 transition-colors text-[10px] font-mono text-amber-800 text-center font-medium">
                      Mode: {health?.executionMode === "shadow" ? "SHADOW (dry-run)" : modeLabel}
                    </Link>
                  </div>
                </div>

                {/* 4. Real Dispatch Actions */}
                <div className="space-y-2.5">
                  <div className="text-[10px] font-mono uppercase text-slate-600 font-semibold tracking-wider">
                    4. Actions
                  </div>
                  <div className="space-y-1.5">
                    {[
                      { label: "Jira comment", href: "/triage" },
                      { label: "Slack post", href: "/incidents" },
                      { label: "Retry CI", href: "/ci" },
                      { label: "Retry build", href: "/build-deploy" },
                      { label: "Squash-merge", href: "/mergegate" },
                      { label: "Host diagnostics / DNS flush", href: "/triage" },
                    ].map((action) => (
                      <Link
                        key={action.label}
                        href={action.href}
                        className="block p-1.5 px-2.5 rounded-lg bg-white border border-slate-200 hover:border-blue-400 hover:text-blue-700 transition-colors text-[11px] font-mono text-slate-800 font-medium"
                      >
                        {action.label}
                      </Link>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Live Decision Stream (1 Col) */}
          <div className="light-card rounded-xl p-6 space-y-4 flex flex-col h-full">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Terminal size={16} className="text-slate-700" />
                <h3 className="text-base font-semibold text-slate-900">Recent Decisions</h3>
              </div>
              <span className="text-[10px] font-mono text-slate-600">{modeLabel}</span>
            </div>

            <div className="flex-1 p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2 overflow-y-auto max-h-[360px]">
              {decisions.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-10 px-3 space-y-3">
                  <p className="text-xs font-mono text-slate-700 font-medium">No decisions recorded yet.</p>
                  <p className="text-[11px] text-slate-600">
                    Run a pipeline to generate live CCEP scores, guardrail traces, and SSE telemetry.
                  </p>
                  <Link href="/triage">
                    <Button size="sm" className="gap-1.5">
                      <Play size={12} /> Run first pipeline
                    </Button>
                  </Link>
                </div>
              ) : (
                decisions.slice(0, 6).map((d) => {
                  const ctx = (d.pipelineRun?.context ?? {}) as Record<string, unknown>;
                  const runRoute =
                    d.pipelineRun?.type === "INCIDENT_RESPONSE"
                      ? "/incidents"
                      : d.pipelineRun?.type === "CI_TRIAGE"
                        ? "/ci"
                        : d.pipelineRun?.type === "BUILD_DEPLOY"
                          ? "/build-deploy"
                          : d.pipelineRun?.type === "MERGEGATE"
                            ? "/mergegate"
                            : "/triage";
                  const href = d.pipelineRunId ? `${runRoute}?runId=${encodeURIComponent(d.pipelineRunId)}` : "/ccep";
                  const displayTitle = d.ticket?.title || (typeof ctx.ticketTitle === "string" && ctx.ticketTitle) || d.id;
                  return (
                    <Link
                      key={d.id}
                      href={href}
                      className="block p-3 rounded-lg bg-white border border-slate-200 hover:border-blue-400 transition-colors space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-mono text-slate-600">{timeAgo(d.createdAt)} #{d.id.slice(0, 5)}</span>
                        <Badge
                          variant={
                            d.decision === "AUTO_RESOLVE"
                              ? "success"
                              : d.decision === "AUTO_RESOLVE_FAILED_VERIFICATION"
                                ? "destructive"
                                : d.decision === "ESCALATE"
                                  ? "warning"
                                  : "outline"
                          }
                        >
                          {d.decision}
                        </Badge>
                      </div>
                      <p className="text-xs text-slate-900 font-mono font-medium truncate">{displayTitle}</p>
                      <p className="text-[10px] text-slate-600 font-mono tabular-nums">CCEP Score: {d.ccepScore.toFixed(3)}</p>
                    </Link>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Bottom Section: Operational Action Queue + CCEP Weights */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Operational Action Queue */}
          <div className="light-card rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ClipboardList size={16} className="text-slate-700" />
                <h3 className="text-base font-semibold text-slate-900">Operational Attention Queue</h3>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-slate-100 text-slate-700 border border-slate-200 font-semibold">
                MODE: {modeLabel}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                {
                  href: "/approvals",
                  label: "Pending Approvals",
                  value: `${pendingApprovals} waiting`,
                  highlight: pendingApprovals > 0 ? "text-amber-700 bg-amber-50 border-amber-200" : "text-emerald-700 bg-emerald-50 border-emerald-200",
                  icon: ClipboardList,
                },
                {
                  href: "/sla",
                  label: "SLA At-Risk / Breached",
                  value: slaSummary ? `${(slaSummary.AT_RISK ?? 0) + (slaSummary.BREACHED ?? 0)} flagged` : "0 flagged",
                  highlight: slaSummary && (slaSummary.BREACHED ?? 0) > 0 ? "text-rose-700 bg-rose-50 border-rose-200" : "text-slate-700 bg-white border-slate-200",
                  icon: Clock,
                },
                {
                  href: "/correlation",
                  label: "Open Alert Clusters",
                  value: `${openAlertGroups} open`,
                  highlight: openAlertGroups > 0 ? "text-blue-700 bg-blue-50 border-blue-200" : "text-slate-700 bg-white border-slate-200",
                  icon: Link2,
                },
                {
                  href: "/settings",
                  label: "Execution Policy",
                  value: health ? (health.mockMode ? "MOCK" : health.executionMode === "shadow" ? "SHADOW" : "AUTO") : "CONFIGURE",
                  highlight: "text-slate-800 bg-white border-slate-200",
                  icon: SettingsIcon,
                },
              ].map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 hover:border-slate-300 hover:bg-white transition-colors flex items-center justify-between gap-2 group"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <item.icon size={15} className="text-slate-600 shrink-0 group-hover:text-slate-900" />
                    <span className="text-xs font-semibold text-slate-800 truncate">{item.label}</span>
                  </div>
                  <span className={`text-[10px] font-mono px-2 py-0.5 rounded border font-bold shrink-0 ${item.highlight}`}>
                    {item.value}
                  </span>
                </Link>
              ))}
            </div>
          </div>

          {/* CCEP Weights Configuration */}
          <div className="light-card rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cpu size={16} className="text-slate-700" />
                <h3 className="text-base font-semibold text-slate-900">CCEP Signal Weights</h3>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-slate-100 text-slate-700 border border-slate-200 font-semibold">
                THRESHOLD: {activeThreshold.toFixed(2)}
              </span>
            </div>

            <div className="space-y-3">
              {[
                { label: "W1 — Model Confidence", key: "w1", val: settings?.weights.w1 ?? 0.2562, color: "bg-slate-900" },
                { label: "W2 — Historical Error Rate", key: "w2", val: settings?.weights.w2 ?? 0.2260, color: "bg-blue-600" },
                { label: "W3 — Guardrail Compliance", key: "w3", val: settings?.weights.w3 ?? 0.1677, color: "bg-emerald-600" },
                { label: "W4 — Action Reversibility", key: "w4", val: settings?.weights.w4 ?? 0.3502, color: "bg-amber-600" },
              ].map((w) => (
                <div key={w.key} className="space-y-1">
                  <div className="flex justify-between text-xs font-mono">
                    <span className="text-slate-600">{w.label}</span>
                    <span className="text-slate-900 font-bold tabular-nums">{w.val.toFixed(3)}</span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden border border-slate-200">
                    <div
                      className={`h-full ${w.color} rounded-full score-bar-fill`}
                      style={{ width: `${w.val * 100}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Modular 6-Workflow Catalog + Architecture FAQ */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Orchestrated Workflow Suite</h2>
              <p className="text-xs text-slate-600">All 6 DAG pipelines share the same audited CCEP escalation policy</p>
            </div>
            <Link href="/dashboard" className="text-xs font-medium text-blue-600 hover:underline inline-flex items-center gap-1">
              Full telemetry <ArrowRight size={12} />
            </Link>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[
              { href: "/triage", title: "Ticket Triage", tag: "ITIL + Host Agent", desc: "Classify Jira tickets, search KB similarity, run allowlisted workstation remediation, or hold for human approval.", icon: Ticket },
              { href: "/incidents", title: "Incident Response", tag: "Sentry + PagerDuty", desc: "Correlate P0–P3 alerts, compute blast radius, post Slack summaries, or escalate critical outages to SRE on-call.", icon: AlertTriangle },
              { href: "/ci", title: "CI Test Triage", tag: "GitHub Actions", desc: "Separate flaky network/timeout test runs from real code regressions using run history flip rates.", icon: GitBranch },
              { href: "/build-deploy", title: "Build & Deploy", tag: "Docker / Release", desc: "Distinguish transient infra blips from missing secrets or compiler errors before retrying deployments.", icon: Rocket },
              { href: "/mergegate", title: "MergeGate PR Review", tag: "Hard Preconditions", desc: "Verify CI green checks, PII/injection diff scans, diff bounds, and protected branch rules before merging.", icon: GitMerge },
              { href: "/knowledge-base", title: "KB Self-Learning", tag: "ChromaDB RAG", desc: "Filter candidate resolutions through quality gates and ingest verified runbooks into the vector index.", icon: BookOpen },
            ].map((wf) => (
              <Link
                key={wf.href}
                href={wf.href}
                className="light-card rounded-xl p-5 flex flex-col justify-between space-y-3 group"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="size-8 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700">
                      <wf.icon size={15} />
                    </div>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-600">
                      {wf.tag}
                    </span>
                  </div>
                  <h3 className="text-sm font-semibold text-slate-900 group-hover:text-blue-600 transition-colors">
                    {wf.title}
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">{wf.desc}</p>
                </div>
                <span className="text-[11px] font-medium text-slate-700 inline-flex items-center gap-1 pt-1">
                  Open workflow <ArrowRight size={12} className="group-hover:translate-x-0.5 transition-transform" />
                </span>
              </Link>
            ))}
          </div>
        </div>

        {/* Clean Accordion Reference */}
        <div className="light-card rounded-xl p-6 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Platform Governance &amp; Architecture FAQ</h3>
            <p className="text-xs text-slate-600">Core operational guarantees across execution, security, and calibration</p>
          </div>
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden bg-white">
            {[
              {
                q: "How does CCEP decide between AUTO_RESOLVE and ESCALATE?",
                a: `Every pipeline evaluates score = w1*(1 - confidence) + w2*category_err + w3*guardrail + w4*reversibility against threshold θ (${activeThreshold.toFixed(2)}), combined with hard safety preconditions (zero PII/injection flags, verified verification checks, and protected-branch rules).`,
              },
              {
                q: "What changes between SHADOW, MOCK, and AUTO execution modes?",
                a: "MOCK returns deterministic connector fixtures with no outbound network calls. SHADOW runs real LLM + CCEP scoring and records shadowOutcome telemetry without mutating external Jira/GitHub/host systems. AUTO executes approved actions end-to-end.",
              },
              {
                q: "How do human overrides update future automated decisions?",
                a: "Submitting an override in Approvals creates a unique HumanOverride record, increments Category.overrideCount atomically in Postgres, and shifts time-decayed category error rates (w2) on subsequent runs.",
              },
              {
                q: "How is outbound workstation remediation secured against remote execution risks?",
                a: "The agent (agent/nexagent-agent.mjs) polls outbound over HTTP(S) without listening ports, verifies per-device HMAC-SHA256 task signatures (taskId|deviceId|action|nonce|expiresAt) before running, and strictly maps enum actions to fixed execFile argument arrays.",
              },
            ].map((item, idx) => {
              const isOpen = openFaqIdx === idx;
              return (
                <div key={item.q}>
                  <button
                    type="button"
                    onClick={() => setOpenFaqIdx(isOpen ? null : idx)}
                    className="w-full px-4 py-3.5 text-left flex items-center justify-between gap-4 hover:bg-slate-50 transition-colors"
                  >
                    <span className="text-xs sm:text-sm font-semibold text-slate-900">{item.q}</span>
                    <ChevronDown
                      size={15}
                      className={`text-slate-500 shrink-0 transition-transform duration-200 ${isOpen ? "rotate-180" : ""}`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-4 pb-4 text-xs text-slate-600 leading-relaxed bg-slate-50/60 border-t border-slate-100 pt-3">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
  );
}
