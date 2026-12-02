"use client";

import React, { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Search,
  ArrowRight,
  RefreshCw,
  ShieldCheck,
  Terminal,
  X,
  CornerDownLeft,
  Ticket,
  AlertTriangle,
  GitBranch,
  Rocket,
  GitMerge,
  BarChart3,
  ClipboardList,
} from "lucide-react";
import { NEXAGENT_COMMANDS } from "@/lib/commands";
import type { Decision } from "@/lib/api";
import { PointerHighlight } from "@/components/ui/pointer-highlight";

interface HeroSplineSectionProps {
  activeDecisionsCount?: number;
  autoRate?: string;
  escalatedCount?: number;
  threshold?: number;
  modeLabel?: string;
  healthLatency?: string;
  isLive?: boolean;
  decisions?: Decision[];
  onRefresh?: () => void;
  isRefreshing?: boolean;
}

const QUICK_ROUTES = [
  { href: "/triage", label: "Ticket Triage", icon: Ticket },
  { href: "/incidents", label: "Live Incidents", icon: AlertTriangle },
  { href: "/ci", label: "CI Triage", icon: GitBranch },
  { href: "/build-deploy", label: "Build & Deploy", icon: Rocket },
  { href: "/mergegate", label: "MergeGate", icon: GitMerge },
  { href: "/approvals", label: "Approvals", icon: ClipboardList },
  { href: "/ccep", label: "CCEP Math", icon: BarChart3 },
];

type CategoryFilter = "All" | "Pipelines" | "AI Intelligence" | "Platform Ops" | "Decisions";

export function HeroSplineSection({
  activeDecisionsCount = 0,
  autoRate = "—",
  escalatedCount = 0,
  threshold = 0.32,
  modeLabel = "CHECKING",
  healthLatency = "—",
  isLive = false,
  decisions = [],
  onRefresh,
  isRefreshing = false,
}: HeroSplineSectionProps) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [activeFilter, setActiveFilter] = useState<CategoryFilter>("All");
  const [selectedIndex, setSelectedIndex] = useState(0);

  const normalizedQuery = query.trim().toLowerCase();

  const matchingCommands = useMemo(() => {
    if (activeFilter === "Decisions") return [];
    return NEXAGENT_COMMANDS.filter((c) => {
      if (activeFilter !== "All" && c.category !== activeFilter) return false;
      if (!normalizedQuery) return true;
      return (
        c.label.toLowerCase().includes(normalizedQuery) ||
        c.desc.toLowerCase().includes(normalizedQuery) ||
        c.category.toLowerCase().includes(normalizedQuery) ||
        c.keywords?.some((k) => k.includes(normalizedQuery))
      );
    }).slice(0, normalizedQuery ? 6 : 5);
  }, [activeFilter, normalizedQuery]);

  const matchingDecisions = useMemo(() => {
    if (activeFilter !== "All" && activeFilter !== "Decisions") return [];
    const list = normalizedQuery
      ? decisions.filter((d) => {
          const title = d.ticket?.title ?? "";
          return (
            title.toLowerCase().includes(normalizedQuery) ||
            d.decision.toLowerCase().includes(normalizedQuery) ||
            d.id.toLowerCase().includes(normalizedQuery)
          );
        })
      : decisions;
    return list.slice(0, 4);
  }, [activeFilter, decisions, normalizedQuery]);

  const combinedItems = useMemo(() => {
    const items: Array<{ key: string; href: string }> = [
      ...matchingCommands.map((c) => ({ key: `cmd-${c.href}`, href: c.href })),
      ...matchingDecisions.map((d) => ({
        key: `dec-${d.id}`,
        href: d.decision === "ESCALATE" ? "/approvals" : "/ccep",
      })),
    ];
    return items;
  }, [matchingCommands, matchingDecisions]);

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      setFocused(false);
      inputRef.current?.blur();
      return;
    }
    if (e.key === "ArrowDown" && combinedItems.length > 0) {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % combinedItems.length);
      return;
    }
    if (e.key === "ArrowUp" && combinedItems.length > 0) {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + combinedItems.length) % combinedItems.length);
      return;
    }
    if (e.key === "Enter" && combinedItems[selectedIndex]) {
      e.preventDefault();
      router.push(combinedItems[selectedIndex].href);
      setFocused(false);
    }
  }

  const showDropdown = focused || normalizedQuery.length > 0;

  return (
    <section className="w-full rounded-2xl bg-white border border-slate-200 shadow-subtle p-6 md:p-8">
      <div className="flex flex-col gap-6">
        {/* Top bar: status badges + refresh */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200 text-slate-700 text-xs font-mono">
              <span
                className={`h-2 w-2 rounded-full ${
                  isLive ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
              CCEP ENGINE · {modeLabel}
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200 text-slate-600 text-xs font-mono">
              API: {healthLatency}
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200 text-slate-600 text-xs font-mono">
              <ShieldCheck className="w-3.5 h-3.5 text-slate-700" />θ = {threshold.toFixed(2)}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-medium transition-colors"
                title="Refresh real-time telemetry"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
                Sync
              </button>
            )}
            <Link
              href="/triage"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors"
            >
              Run Triage
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>

        {/* Clean non-gradient editorial heading */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-2">
            <h1 className="text-2xl sm:text-3xl md:text-4xl font-bold font-display tracking-tight text-slate-900 leading-tight">
              Autonomous Triage.{" "}
              <PointerHighlight
                rectangleClassName="bg-slate-100 border-slate-300"
                pointerClassName="text-slate-700"
              >
                <span className="text-slate-900">Calibrated Escalation.</span>
              </PointerHighlight>
            </h1>
            <p className="text-sm text-slate-500 max-w-3xl leading-relaxed">
              Search live decisions, jump to any of the 6 DAG pipelines, or inspect deterministic CCEP risk attribution across your stack.
            </p>
          </div>

          {/* Flat 4-metric architectural ledger */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 shrink-0">
            <div className="px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-[10px] font-mono uppercase tracking-wider text-slate-500">Decisions</p>
              <p className="text-lg font-bold text-slate-900 tabular-nums">{activeDecisionsCount}</p>
            </div>
            <div className="px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-[10px] font-mono uppercase tracking-wider text-slate-500">Auto-Resolve</p>
              <p className="text-lg font-bold text-emerald-700 tabular-nums">{autoRate}</p>
            </div>
            <div className="px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-[10px] font-mono uppercase tracking-wider text-slate-500">Escalated</p>
              <p className="text-lg font-bold text-amber-700 tabular-nums">
                {activeDecisionsCount === 0 ? "—" : escalatedCount}
              </p>
            </div>
            <div className="px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-[10px] font-mono uppercase tracking-wider text-slate-500">Gate Policy</p>
              <p className="text-lg font-bold text-slate-900 tabular-nums font-mono">θ={threshold.toFixed(2)}</p>
            </div>
          </div>
        </div>

        {/* Next.js Docs / Vercel Command Search Bar */}
        <div className="relative">
          <div className="flex items-center gap-3 px-4 h-12 rounded-xl border border-slate-300 bg-slate-50/70 focus-within:bg-white focus-within:border-slate-900 focus-within:ring-2 focus-within:ring-slate-900/10 transition-all">
            <Search className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onFocus={() => setFocused(true)}
              onBlur={() => setTimeout(() => setFocused(false), 180)}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelectedIndex(0);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Search workflows, recent decisions, CI/MergeGate, or KB runbooks..."
              className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 outline-none"
              aria-label="Search workflows and live decisions"
            />
            {query && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-200/70"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            <kbd className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono rounded-md bg-white border border-slate-200 text-slate-500 shrink-0">
              ⌘K
            </kbd>
          </div>

          {/* Search Scope Tabs & Results Panel */}
          {showDropdown && (
            <div
              onMouseDown={(e) => e.preventDefault()}
              className="mt-2 rounded-xl border border-slate-200 bg-white shadow-lg overflow-hidden"
            >
              {/* Filter Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-100 bg-slate-50/80">
                <div className="flex flex-wrap items-center gap-1">
                  {(["All", "Pipelines", "AI Intelligence", "Platform Ops", "Decisions"] as CategoryFilter[]).map(
                    (tab) => (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => {
                          setActiveFilter(tab);
                          setSelectedIndex(0);
                        }}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                          activeFilter === tab
                            ? "bg-slate-900 text-white"
                            : "text-slate-600 hover:bg-slate-200/60"
                        }`}
                      >
                        {tab}
                      </button>
                    )
                  )}
                </div>
                <span className="text-[11px] font-mono text-slate-400 hidden sm:inline-flex items-center gap-1">
                  <CornerDownLeft className="w-3 h-3" /> Enter to open · Esc to close
                </span>
              </div>

              <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {matchingCommands.length === 0 && matchingDecisions.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No matching workflows or decisions for &ldquo;{query}&rdquo;.
                  </div>
                ) : (
                  <>
                    {matchingCommands.map((cmd, idx) => {
                      const Icon = cmd.icon;
                      const isActive = idx === selectedIndex;
                      return (
                        <Link
                          key={cmd.href}
                          href={cmd.href}
                          onMouseEnter={() => setSelectedIndex(idx)}
                          className={`flex items-center justify-between px-4 py-2.5 text-xs transition-colors ${
                            isActive ? "bg-slate-100" : "hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-7 h-7 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0 text-slate-700">
                              <Icon className="w-3.5 h-3.5" />
                            </div>
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900 truncate">{cmd.label}</p>
                              <p className="text-[11px] text-slate-500 truncate">{cmd.desc}</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[10px] font-mono text-slate-500 bg-slate-100 px-2 py-0.5 rounded border border-slate-200">
                              {cmd.category}
                            </span>
                            <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                          </div>
                        </Link>
                      );
                    })}

                    {matchingDecisions.map((dec, dIdx) => {
                      const idx = matchingCommands.length + dIdx;
                      const isActive = idx === selectedIndex;
                      const dest = dec.decision === "ESCALATE" ? "/approvals" : "/ccep";
                      return (
                        <Link
                          key={dec.id}
                          href={dest}
                          onMouseEnter={() => setSelectedIndex(idx)}
                          className={`flex items-center justify-between px-4 py-2.5 text-xs transition-colors ${
                            isActive ? "bg-slate-100" : "hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-7 h-7 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
                              <Terminal className="w-3.5 h-3.5" />
                            </div>
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900 truncate">
                                {dec.ticket?.title || `Decision #${dec.id.slice(0, 8)}`}
                              </p>
                              <p className="text-[11px] font-mono text-slate-500">
                                CCEP {dec.ccepScore.toFixed(3)} · {dec.decision}
                              </p>
                            </div>
                          </div>
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 shrink-0">
                            Live Decision
                          </span>
                        </Link>
                      );
                    })}
                  </>
                )}
              </div>
            </div>
          )}

          {/* Clean Quick Jump Links */}
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <span className="text-[11px] font-mono text-slate-400 uppercase tracking-wider mr-1">
              Quick jump:
            </span>
            {QUICK_ROUTES.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white hover:bg-slate-100 border border-slate-200 text-xs font-medium text-slate-700 transition-colors"
                >
                  <Icon className="w-3.5 h-3.5 text-slate-500" />
                  {item.label}
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
