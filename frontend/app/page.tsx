"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, type Decision, type HealthStatus } from "@/lib/api";
import {
  Ticket, AlertTriangle, GitBranch, Rocket, GitMerge,
  CheckCircle2, XCircle, Clock, Zap, ArrowRight, RefreshCw
} from "lucide-react";
import { cn } from "@/lib/utils";

function timeAgo(date: string) {
  const s = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const PIPELINES = [
  { href: "/triage",       label: "Ticket Triage",     icon: Ticket,        desc: "Auto-resolves IT tickets via Jira + Slack" },
  { href: "/incidents",    label: "Incident Response",  icon: AlertTriangle, desc: "Triages production alerts from Sentry" },
  { href: "/ci",           label: "CI Triage",          icon: GitBranch,     desc: "Flaky test detection via GitHub Actions" },
  { href: "/build-deploy", label: "Build & Deploy",     icon: Rocket,        desc: "Classifies transient vs code failures" },
  { href: "/mergegate",    label: "MergeGate",          icon: GitMerge,      desc: "AI-scored PR merge decisions" },
];

export default function OverviewPage() {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [loading, setLoading] = useState(true);

  function load() {
    setLoading(true);
    Promise.all([
      api.health().catch(() => null),
      api.decisions.list().catch(() => [] as Decision[]),
    ]).then(([h, d]) => {
      setHealth(h);
      setDecisions(d as Decision[]);
    }).finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

  const total      = decisions.length;
  const resolved   = decisions.filter(d => d.decision === "AUTO_RESOLVE").length;
  const escalated  = total - resolved;
  const autoRate   = total ? ((resolved / total) * 100).toFixed(1) : "—";
  const avgCcep    = total ? (decisions.reduce((s, d) => s + d.ccepScore, 0) / total).toFixed(3) : "—";
  const isLive     = health && !health.mockMode;
  const recent     = decisions.slice(0, 5);

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-5xl mx-auto px-6 py-10 space-y-10">

        {/* Header */}
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className={cn(
                "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold",
                isLive ? "bg-emerald-50 text-emerald-700 border border-emerald-200" : "bg-amber-50 text-amber-700 border border-amber-200"
              )}>
                <span className={cn("w-1.5 h-1.5 rounded-full", isLive ? "bg-emerald-500 animate-pulse" : "bg-amber-400")} />
                {isLive ? "Live Mode" : "Demo Mode"}
              </span>
              {health?.executionMode === "auto" && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                  <Zap size={10} /> Auto-Execute
                </span>
              )}
            </div>
            <h1 className="text-2xl font-bold text-slate-900">NexAgent</h1>
            <p className="text-sm text-slate-500 mt-0.5">AI-powered agentic operations — 5 live pipelines</p>
          </div>
          <button onClick={load} className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-white border border-transparent hover:border-slate-200 transition-all">
            <RefreshCw size={15} className={cn(loading && "animate-spin")} />
          </button>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[
            { label: "Total Decisions", value: total || "—", sub: "all pipelines" },
            { label: "Auto-Resolved", value: resolved || "—", sub: `${autoRate}% rate`, color: "text-emerald-600" },
            { label: "Escalated", value: escalated || "—", sub: "human review", color: "text-amber-600" },
            { label: "Avg CCEP Score", value: avgCcep, sub: "threshold 0.32" },
          ].map(stat => (
            <div key={stat.label} className="bg-white rounded-xl border border-slate-200 px-4 py-4">
              <p className="text-xs text-slate-500 font-medium">{stat.label}</p>
              <p className={cn("text-2xl font-bold mt-1", stat.color ?? "text-slate-900")}>{stat.value}</p>
              <p className="text-xs text-slate-400 mt-0.5">{stat.sub}</p>
            </div>
          ))}
        </div>

        {/* Pipelines */}
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-widest text-slate-400 mb-3">Pipelines</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {PIPELINES.map(p => {
              const Icon = p.icon;
              const pipelineDecisions = decisions.filter(d =>
                d.pipelineType?.toUpperCase().includes(p.href.replace("/","").replace("-","_").toUpperCase()) ||
                d.pipelineType?.toUpperCase().includes(p.label.toUpperCase().split(" ")[0])
              );
              const lastRun = pipelineDecisions[0];
              return (
                <Link key={p.href} href={p.href} className="group bg-white rounded-xl border border-slate-200 hover:border-blue-300 hover:shadow-sm transition-all p-4">
                  <div className="flex items-start justify-between mb-3">
                    <div className="w-8 h-8 rounded-lg bg-slate-900 flex items-center justify-center">
                      <Icon size={15} className="text-white" />
                    </div>
                    <ArrowRight size={14} className="text-slate-300 group-hover:text-blue-500 group-hover:translate-x-0.5 transition-all mt-1" />
                  </div>
                  <p className="font-semibold text-sm text-slate-900">{p.label}</p>
                  <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{p.desc}</p>
                  {lastRun && (
                    <div className="mt-3 flex items-center gap-1.5">
                      {lastRun.decision === "AUTO_RESOLVE"
                        ? <CheckCircle2 size={11} className="text-emerald-500" />
                        : <XCircle size={11} className="text-amber-500" />}
                      <span className="text-[10px] text-slate-400">{lastRun.decision === "AUTO_RESOLVE" ? "Auto-resolved" : "Escalated"} · {timeAgo(lastRun.createdAt)}</span>
                    </div>
                  )}
                </Link>
              );
            })}
          </div>
        </div>

        {/* Recent Decisions */}
        {recent.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-semibold uppercase tracking-widest text-slate-400">Recent Decisions</h2>
              <Link href="/audit" className="text-xs text-blue-600 hover:underline">View all →</Link>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
              {recent.map(d => (
                <div key={d.id} className="flex items-center justify-between px-4 py-3">
                  <div className="flex items-center gap-3">
                    {d.decision === "AUTO_RESOLVE"
                      ? <CheckCircle2 size={14} className="text-emerald-500 shrink-0" />
                      : <XCircle size={14} className="text-amber-500 shrink-0" />}
                    <div>
                      <p className="text-xs font-medium text-slate-800">{d.pipelineType?.replace(/_/g, " ")}</p>
                      <p className="text-[10px] text-slate-400">CCEP {d.ccepScore.toFixed(3)} · {timeAgo(d.createdAt)}</p>
                    </div>
                  </div>
                  <span className={cn(
                    "text-[10px] font-semibold px-2 py-0.5 rounded-full",
                    d.decision === "AUTO_RESOLVE"
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-amber-50 text-amber-700"
                  )}>
                    {d.decision === "AUTO_RESOLVE" ? "RESOLVED" : "ESCALATED"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* System Status */}
        <div className="flex items-center justify-between py-3 px-4 bg-white rounded-xl border border-slate-200 text-xs text-slate-500">
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-1.5">
              <span className={cn("w-1.5 h-1.5 rounded-full", health?.status === "UP" ? "bg-emerald-400" : "bg-red-400")} />
              Backend {health?.status ?? "—"}
            </span>
            <span className="flex items-center gap-1.5">
              <span className={cn("w-1.5 h-1.5 rounded-full", health?.db ? "bg-emerald-400" : "bg-red-400")} />
              Database {health?.db ? "connected" : "offline"}
            </span>
            <span className="flex items-center gap-1.5">
              <Clock size={11} />
              v{health?.version ?? "—"}
            </span>
          </div>
          <Link href="/ccep" className="text-blue-600 hover:underline flex items-center gap-1">
            CCEP Engine <ArrowRight size={10} />
          </Link>
        </div>

      </div>
    </div>
  );
}
