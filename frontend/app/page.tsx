"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardSpotlight } from "@/components/ui/card-spotlight";
import { HeroSplineSection } from "@/components/HeroSplineSection";
import {
  TextRevealCard,
  TextRevealCardTitle,
  TextRevealCardDescription,
} from "@/components/ui/text-reveal-card";
import { api, type Decision, type Settings, type HealthStatus } from "@/lib/api";
import {
  Cpu, Database, Zap, Server, Bot, Terminal, Layers, Play,
  Ticket, AlertTriangle, GitBranch, Rocket, GitMerge, BookOpen,
  ArrowRight, ChevronDown
} from "lucide-react";

function ServiceDot({ status }: { status?: string }) {
  const isUp = status === "UP" || status === "CHROMA" || status === "AUTO";
  return (
    <span
      className={`w-2 h-2 rounded-full inline-block ${
        isUp ? "bg-emerald-500" : status === "MOCK" || status === "FALLBACK" || status === "SHADOW" ? "bg-amber-500" : "bg-rose-500"
      }`}
    />
  );
}

function timeAgo(date: string) {
  const seconds = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export default function OverviewPage() {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [healthLatency, setHealthLatency] = useState<string>("—");
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);

  function loadAll() {
    setIsRefreshing(true);
    const t0 = performance.now();
    Promise.all([
      api.health().then((h) => {
        setHealthLatency(`${Math.max(1, Math.round(performance.now() - t0))}ms`);
        return h;
      }).catch(() => {
        setHealthLatency("offline");
        return null;
      }),
      api.decisions.list().catch(() => []),
      api.settings.get().catch(() => null),
    ])
      .then(([h, d, s]) => {
        setHealth(h);
        setDecisions(d as Decision[]);
        setSettings(s);
        setLastChecked(new Date());
      })
      .catch((e) => setError(String(e)))
      .finally(() => setIsRefreshing(false));
  }

  useEffect(() => {
    loadAll();
    const id = setInterval(loadAll, 30_000);
    return () => clearInterval(id);
  }, []);

  const autoResolved = decisions.filter((d) => d.decision === "AUTO_RESOLVE").length;
  const escalatedCount = decisions.length - autoResolved;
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
    : "OFFLINE";

  return (
    <AppShell>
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
          healthLatency={healthLatency}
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

        {/* Aceternity Card Spotlight KPI Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 stagger-in">
          {/* Total Decisions */}
          <CardSpotlight color="#38bdf8" className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">Total Decisions</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                LIVE
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-extrabold text-slate-900 font-display tracking-tight">
                {totalCount > 0 ? totalCount.toLocaleString() : "—"}
              </p>
              <span className="text-[10px] font-mono text-slate-400">ALL TIME</span>
            </div>
            <p className="text-[10px] text-slate-400 font-mono">
              {totalCount === 0 ? "Run a pipeline to see live data" : `${autoResolved} auto-resolved · ${totalCount - autoResolved} escalated`}
            </p>
          </CardSpotlight>

          {/* Auto-Resolve Rate */}
          <CardSpotlight color="#10b981" className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">Auto-Resolve Rate</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                LIVE
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-extrabold text-emerald-600 font-display tracking-tight">
                {autoRate}
              </p>
              <span className="text-[10px] font-mono text-slate-400">θ = {settings?.ccepThreshold ?? "0.32"}</span>
            </div>
            <p className="text-[10px] text-slate-400 font-mono">
              {totalCount === 0 ? "No decisions yet" : "Score < threshold → auto-resolve"}
            </p>
          </CardSpotlight>

          {/* Avg CCEP Score */}
          <CardSpotlight color="#6366f1" className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">Avg CCEP Score</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                LIVE
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-extrabold text-slate-900 font-display tracking-tight">
                {avgCCEP}
              </p>
              <span className="text-[10px] font-mono text-slate-400">ESCALATE ≥ {settings?.ccepThreshold ?? "0.32"}</span>
            </div>
            <p className="text-[10px] text-slate-400 font-mono">
              {totalCount === 0 ? "No decisions yet" : "Higher score = higher risk"}
            </p>
          </CardSpotlight>

          {/* Pipelines */}
          <CardSpotlight color="#3b82f6" className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">Active Pipelines</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                6 WORKFLOWS
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-extrabold text-blue-600 font-display tracking-tight">
                6
              </p>
              <span className="text-[10px] font-mono text-slate-400">COVERAGE</span>
            </div>
            <p className="text-[10px] text-slate-400 font-mono">
              Triage · Incident · KB · CI · Build · MergeGate
            </p>
          </CardSpotlight>
        </div>

        {/* Middle Section: Interactive Visual AI Pipeline + Live Incident Feed */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Interactive AI Decision Pipeline (2 Cols) */}
          <div className="lg:col-span-2 light-card rounded-2xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-200">
                  <Layers size={16} />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 font-display">Interactive AI Decision Pipeline</h3>
                  <p className="text-xs text-slate-500">Signal ingestion, multi-agent consensus, and automated execution</p>
                </div>
              </div>
              <span className="px-2.5 py-1 rounded-full text-[10px] font-mono font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                ACTIVE MESH
              </span>
            </div>

            {/* Topology Pipeline Map */}
            <div className="rounded-xl p-5 bg-slate-50 border border-slate-200/80 overflow-x-auto">
              <div className="min-w-[600px] grid grid-cols-4 gap-4">
                {/* 1. Ingestion (real connectors only) */}
                <div className="space-y-2.5">
                  <div className="text-[10px] font-mono uppercase text-slate-500 font-bold tracking-wider">
                    1. Sources
                  </div>
                  <div className="space-y-1.5">
                    {["Jira", "Slack", "GitHub", "Sentry", "PagerDuty", "MCP"].map((src) => (
                      <div
                        key={src}
                        className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-slate-300 transition-colors text-xs font-mono text-slate-700 flex items-center justify-between shadow-xs"
                      >
                        <span>{src}</span>
                        <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
                      </div>
                    ))}
                  </div>
                </div>

                {/* 2. Multi-Agent */}
                <div className="space-y-2.5">
                  <div className="text-[10px] font-mono uppercase text-slate-500 font-bold tracking-wider">
                    2. Multi-Agent
                  </div>
                  <div className="space-y-1.5">
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200 text-xs font-mono space-y-1 shadow-xs">
                      <div className="flex justify-between text-slate-900 font-bold">
                        <span>Gemini Flash</span>
                        <span className="text-blue-600">LLM-1</span>
                      </div>
                      <p className="text-[10px] text-slate-500">Root-cause inference</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200 text-xs font-mono space-y-1 shadow-xs">
                      <div className="flex justify-between text-slate-900 font-bold">
                        <span>Groq Llama-3</span>
                        <span className="text-blue-600">LLM-2</span>
                      </div>
                      <p className="text-[10px] text-slate-500">Consensus validation</p>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-100 border border-slate-200 text-[10px] font-mono text-slate-600 text-center font-medium">
                      Cosine Similarity Gate
                    </div>
                  </div>
                </div>

                {/* 3. CCEP Engine */}
                <div className="space-y-2.5">
                  <div className="text-[10px] font-mono uppercase text-slate-500 font-bold tracking-wider">
                    3. CCEP Engine
                  </div>
                  <div className="space-y-1.5">
                    <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-mono">
                      <span className="text-emerald-800 font-bold block">Score &lt; θ ({activeThreshold.toFixed(2)})</span>
                      <span className="text-[10px] text-emerald-600">→ AUTO_RESOLVE (if preconditions pass)</span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs font-mono">
                      <span className="text-rose-800 font-bold block">Score ≥ θ ({activeThreshold.toFixed(2)})</span>
                      <span className="text-[10px] text-rose-600">→ ESCALATE to human</span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[10px] font-mono text-amber-700 text-center font-medium">
                      Mode: {health?.executionMode === "shadow" ? "SHADOW (dry-run)" : modeLabel}
                    </div>
                  </div>
                </div>

                {/* 4. Real Dispatch Actions */}
                <div className="space-y-2.5">
                  <div className="text-[10px] font-mono uppercase text-slate-500 font-bold tracking-wider">
                    4. Actions
                  </div>
                  <div className="space-y-1.5">
                    {[
                      "Jira comment",
                      "Slack post",
                      "Retry CI",
                      "Retry build",
                      "Squash-merge",
                      "Host diagnostics / DNS flush",
                    ].map((action) => (
                      <div key={action} className="p-1.5 px-2.5 rounded-lg bg-white border border-slate-200 text-[11px] font-mono text-slate-800 shadow-xs font-medium">
                        {action}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Live Decision Stream (1 Col) */}
          <div className="light-card rounded-2xl p-6 space-y-4 flex flex-col h-full">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Terminal size={16} className="text-slate-700" />
                <h3 className="text-base font-bold text-slate-900 font-display">Recent Decisions</h3>
              </div>
              <span className="text-[10px] font-mono text-slate-400">{modeLabel}</span>
            </div>

            <div className="flex-1 p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2 overflow-y-auto max-h-[360px]">
              {decisions.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-10 px-3 space-y-3">
                  <p className="text-xs font-mono text-slate-700 font-medium">No decisions recorded yet.</p>
                  <p className="text-[11px] text-slate-500">
                    Run a pipeline to generate live CCEP scores, guardrail traces, and SSE telemetry.
                  </p>
                  <Link href="/triage">
                    <Button size="sm" className="gap-1.5">
                      <Play size={12} /> Run first pipeline
                    </Button>
                  </Link>
                </div>
              ) : (
                decisions.slice(0, 6).map((d) => (
                  <div
                    key={d.id}
                    className="p-3 rounded-lg bg-white border border-slate-200 space-y-1 shadow-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-mono text-slate-500">{timeAgo(d.createdAt)} #{d.id.slice(0, 5)}</span>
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
                    <p className="text-xs text-slate-900 font-mono font-medium truncate">{d.ticket?.title || d.id}</p>
                    <p className="text-[10px] text-slate-500 font-mono">CCEP Score: {d.ccepScore.toFixed(3)}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Bottom Section: System Health + CCEP Weights */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* System Infrastructure */}
          <div className="light-card rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Server size={16} className="text-slate-700" />
                <h3 className="text-base font-bold text-slate-900 font-display">System Infrastructure Mesh</h3>
              </div>
              <span className="text-xs text-slate-500 font-mono">
                {lastChecked ? `Checked ${lastChecked.toLocaleTimeString()}` : "Checking..."}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              {[
                { label: "Backend API (Express)", status: health ? "UP" : "DOWN", icon: Server },
                { label: "PostgreSQL Database",  status: health?.db ? "UP" : "DOWN", icon: Database },
                { label: "Knowledge Base Store", status: health?.kb === "chroma" ? "CHROMA" : health?.kb === "fallback" ? "FALLBACK" : "DOWN", icon: Zap },
                { label: "Execution / LLM Mode", status: health ? (health.mockMode ? "MOCK" : health.executionMode === "shadow" ? "SHADOW" : "AUTO") : "DOWN", icon: Bot },
              ].map((svc) => (
                <div
                  key={svc.label}
                  className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-between"
                >
                  <div className="flex items-center gap-2.5">
                    <svc.icon size={15} className="text-slate-600" />
                    <span className="text-xs font-semibold text-slate-800">{svc.label}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <ServiceDot status={svc.status} />
                    <span className="text-[10px] font-mono text-slate-700 font-bold">{svc.status}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* CCEP Weights Configuration */}
          <div className="light-card rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cpu size={16} className="text-slate-700" />
                <h3 className="text-base font-bold text-slate-900 font-display">CCEP Signal Weights</h3>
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
                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden border border-slate-200/60">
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

        {/* Modular 6-Workflow Catalog + Architecture FAQ (ChatDeck-style clean sections) */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900 font-display">Orchestrated Workflow Suite</h2>
              <p className="text-xs text-slate-500">All 6 DAG pipelines share the same audited CCEP escalation policy</p>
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
                    <div className="w-8 h-8 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700">
                      <wf.icon size={15} />
                    </div>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-600">
                      {wf.tag}
                    </span>
                  </div>
                  <h3 className="text-sm font-semibold text-slate-900 font-display group-hover:text-blue-600 transition-colors">
                    {wf.title}
                  </h3>
                  <p className="text-xs text-slate-500 leading-relaxed">{wf.desc}</p>
                </div>
                <span className="text-[11px] font-medium text-slate-700 inline-flex items-center gap-1 pt-1">
                  Open workflow <ArrowRight size={12} className="group-hover:translate-x-0.5 transition-transform" />
                </span>
              </Link>
            ))}
          </div>
        </div>

        {/* Clean Accordion Reference */}
        <div className="light-card rounded-2xl p-6 space-y-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 font-display">Platform Governance & Architecture FAQ</h3>
            <p className="text-xs text-slate-500">Core operational guarantees across execution, security, and calibration</p>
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
    </AppShell>
  );
}
