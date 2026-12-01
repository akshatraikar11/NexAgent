"use client";

import React from "react";
import { ShieldCheck, GitBranch, Activity, Cpu } from "lucide-react";
import { cn } from "@/lib/utils";

interface SplineSceneProps {
  scene?: string;
  className?: string;
  threshold?: number;
  decisionCount?: number;
  modeLabel?: string;
}

/**
 * Local zero-CDN CCEP Topology Visualizer (replaces external unpkg/spline.design CDN
 * dependency so dashboards render deterministically offline without third-party scripts).
 */
export function SplineScene({
  className,
  threshold = 0.32,
  decisionCount = 0,
  modeLabel = "MOCK",
}: SplineSceneProps) {
  return (
    <div
      className={cn(
        "relative w-full h-full overflow-hidden select-none flex flex-col justify-between p-6 bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950/80",
        className
      )}
    >
      {/* Subtle radial glow */}
      <div className="absolute -top-16 -right-16 w-56 h-56 rounded-full bg-cyan-500/15 blur-3xl pointer-events-none" />
      <div className="absolute -bottom-16 -left-16 w-56 h-56 rounded-full bg-indigo-500/15 blur-3xl pointer-events-none" />

      {/* Header bar */}
      <div className="relative z-10 flex items-center justify-between text-[11px] font-mono">
        <span className="text-cyan-300 flex items-center gap-1.5">
          <Cpu className="w-3.5 h-3.5" />
          CCEP_GATE_TOPOLOGY
        </span>
        <span className="px-2 py-0.5 rounded bg-slate-800/90 border border-slate-700 text-slate-300">
          MODE: {modeLabel}
        </span>
      </div>

      {/* Central SVG Concentric Signal Mesh */}
      <div className="relative z-10 flex items-center justify-center my-auto py-4">
        <svg viewBox="0 0 260 180" className="w-full max-w-[260px] h-auto" aria-label="CCEP four-signal gate diagram">
          <defs>
            <linearGradient id="ccepRing" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.8" />
              <stop offset="100%" stopColor="#818cf8" stopOpacity="0.8" />
            </linearGradient>
          </defs>
          {/* Orbit rings */}
          <circle cx="130" cy="90" r="72" fill="none" stroke="#1e293b" strokeWidth="1.5" strokeDasharray="4 4" />
          <circle cx="130" cy="90" r="52" fill="none" stroke="url(#ccepRing)" strokeWidth="2" opacity="0.65" />
          <circle cx="130" cy="90" r="32" fill="#0f172a" stroke="#38bdf8" strokeWidth="1.5" />

          {/* Connectors to 4 signals */}
          <line x1="40" y1="35" x2="106" y2="70" stroke="#38bdf8" strokeWidth="1.2" strokeOpacity="0.5" />
          <line x1="220" y1="35" x2="154" y2="70" stroke="#818cf8" strokeWidth="1.2" strokeOpacity="0.5" />
          <line x1="40" y1="145" x2="106" y2="110" stroke="#34d399" strokeWidth="1.2" strokeOpacity="0.5" />
          <line x1="220" y1="145" x2="154" y2="110" stroke="#fbbf24" strokeWidth="1.2" strokeOpacity="0.5" />

          {/* Signal nodes */}
          <rect x="8" y="20" width="58" height="22" rx="6" fill="#0f172a" stroke="#38bdf8" strokeWidth="1" />
          <text x="37" y="34" textAnchor="middle" fill="#7dd3fc" fontSize="9" fontFamily="monospace">w1 CONF</text>

          <rect x="194" y="20" width="58" height="22" rx="6" fill="#0f172a" stroke="#818cf8" strokeWidth="1" />
          <text x="223" y="34" textAnchor="middle" fill="#a5b4fc" fontSize="9" fontFamily="monospace">w2 ERR</text>

          <rect x="8" y="138" width="58" height="22" rx="6" fill="#0f172a" stroke="#34d399" strokeWidth="1" />
          <text x="37" y="152" textAnchor="middle" fill="#6ee7b7" fontSize="9" fontFamily="monospace">w3 GUARD</text>

          <rect x="194" y="138" width="58" height="22" rx="6" fill="#0f172a" stroke="#fbbf24" strokeWidth="1" />
          <text x="223" y="152" textAnchor="middle" fill="#fcd34d" fontSize="9" fontFamily="monospace">w4 REV</text>

          {/* Center threshold */}
          <text x="130" y="86" textAnchor="middle" fill="#f8fafc" fontSize="11" fontWeight="bold" fontFamily="monospace">
            θ = {threshold.toFixed(2)}
          </text>
          <text x="130" y="100" textAnchor="middle" fill="#94a3b8" fontSize="8" fontFamily="monospace">
            GATE RULE
          </text>
        </svg>
      </div>

      {/* Footer stats */}
      <div className="relative z-10 grid grid-cols-3 gap-2 text-[10px] font-mono">
        <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800 flex items-center gap-1.5 text-slate-300">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>Score &lt; θ Auto</span>
        </div>
        <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800 flex items-center gap-1.5 text-slate-300">
          <GitBranch className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span>6 DAG Flows</span>
        </div>
        <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800 flex items-center gap-1.5 text-slate-300">
          <Activity className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <span>{decisionCount} Logged</span>
        </div>
      </div>
    </div>
  );
}
