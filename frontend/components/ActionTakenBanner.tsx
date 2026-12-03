"use client";

import { CheckCircle2, Ban } from "lucide-react";
import { resolveFixReport, type FixReport } from "@/lib/fixReport";

export function ActionTakenBanner({
  decision,
  stepResults,
  problem,
}: {
  decision?: string;
  stepResults?: Record<string, unknown>;
  problem?: string;
}) {
  const report: FixReport | null = resolveFixReport(decision, stepResults, problem);
  if (!report) return null;

  const ok = report.verified;
  return (
    <div
      className={`rounded-xl border-2 p-4 space-y-3 ${
        ok ? "border-emerald-500 bg-emerald-50" : "border-amber-500 bg-amber-50"
      }`}
    >
      <div className="flex items-center gap-2">
        {ok ? <CheckCircle2 className="text-emerald-700 shrink-0" size={22} /> : <Ban className="text-amber-800 shrink-0" size={22} />}
        <p className="text-base font-bold tracking-tight text-slate-900">
          {ok ? "This run changed a system (auto-resolve)" : "This run did not fix anything"}
        </p>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="rounded-lg bg-white/80 border border-black/5 p-3">
          <p className="text-[10px] font-mono uppercase tracking-wider text-slate-500 font-semibold">Problem</p>
          <p className="text-sm font-semibold text-slate-900 mt-1 leading-snug">{report.problem}</p>
        </div>
        <div className="rounded-lg bg-white/80 border border-black/5 p-3">
          <p className="text-[10px] font-mono uppercase tracking-wider text-slate-500 font-semibold">Action taken</p>
          <p className="text-sm font-semibold text-slate-900 mt-1 leading-snug">{report.actionTaken}</p>
        </div>
        <div className="rounded-lg bg-white/80 border border-black/5 p-3">
          <p className="text-[10px] font-mono uppercase tracking-wider text-slate-500 font-semibold">
            {ok ? "Verified" : "Not verified"}
          </p>
          <p className="text-sm font-semibold text-slate-900 mt-1 leading-snug font-mono text-[12px]">{report.tool}</p>
        </div>
      </div>
      {report.result ? (
        <p className="text-xs text-slate-700 leading-relaxed">{report.result}</p>
      ) : null}
    </div>
  );
}
