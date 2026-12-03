"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { api, type Decision, type Settings } from "@/lib/api";
import { RadarChart, Radar, PolarGrid, PolarAngleAxis, ResponsiveContainer, Tooltip } from "recharts";
import { AlertCircle, CheckCircle2, Search, BarChart3, ArrowRight } from "lucide-react";

const PIPELINE_ROUTE: Record<string, string> = {
  TICKET_TRIAGE: "/triage",
  INCIDENT_RESPONSE: "/incidents",
  CI_TRIAGE: "/ci",
  BUILD_DEPLOY: "/build-deploy",
  MERGEGATE: "/mergegate",
  KB_SELF_LEARNING: "/knowledge-base",
};

function getDecisionTitle(dec: Decision): string {
  const ctx = (dec.pipelineRun?.context ?? {}) as Record<string, unknown>;
  return (
    dec.ticket?.title ??
    (typeof ctx.ticketTitle === "string" && ctx.ticketTitle ? ctx.ticketTitle : undefined) ??
    `Decision ${dec.id.slice(0, 12)}…`
  );
}

export default function CCEPPage() {
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [selected, setSelected] = useState<Decision | null>(null);
  const [search, setSearch] = useState("");
  const [assertionError, setAssertionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  function selectDecision(dec: Decision) {
    setSelected(dec);

    const sb = dec.signalBreakdown;
    const sum = Number(
      (sb.modelConfidenceContribution + sb.historicalErrorRateContribution +
       sb.guardrailFlagsContribution + sb.actionReversibilityContribution).toFixed(4)
    );
    const diff = Math.abs(sum - dec.ccepScore);
    if (diff > 0.001) {
      setAssertionError(`Attribution mismatch: sum(contributions)=${sum} != ccepScore=${dec.ccepScore} (diff=${diff.toFixed(6)})`);
    } else {
      setAssertionError(null);
    }
  }

  useEffect(() => {
    Promise.all([api.decisions.list(1, 100).catch(() => []), api.settings.get().catch(() => null)])
      .then(([d, s]) => {
        const list = d as Decision[];
        setDecisions(list);
        setSettings(s);
        if (list.length > 0) {
          selectDecision(list[0]);
        }
      })
      .finally(() => setLoading(false));
  }, []);

  const filteredDecisions = decisions.filter((d) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      getDecisionTitle(d).toLowerCase().includes(q) ||
      (d.pipelineRun?.type ?? "").toLowerCase().includes(q) ||
      d.decision.toLowerCase().includes(q) ||
      d.id.toLowerCase().includes(q)
    );
  });

  const sb = selected?.signalBreakdown;
  const radarData = sb ? [
    { signal: "1−Confidence", value: Number((sb.modelConfidenceContribution).toFixed(4)), weight: settings?.weights.w1 ?? 0 },
    { signal: "Hist. Error", value: Number((sb.historicalErrorRateContribution).toFixed(4)), weight: settings?.weights.w2 ?? 0 },
    { signal: "Guardrails", value: Number((sb.guardrailFlagsContribution).toFixed(4)), weight: settings?.weights.w3 ?? 0 },
    { signal: "Reversibility", value: Number((sb.actionReversibilityContribution).toFixed(4)), weight: settings?.weights.w4 ?? 0 },
  ] : [];

  const selectedRunHref =
    selected?.pipelineRun?.type && selected?.pipelineRunId
      ? `${PIPELINE_ROUTE[selected.pipelineRun.type] ?? "/triage"}?runId=${encodeURIComponent(selected.pipelineRunId)}`
      : null;

  return (
      <div className="space-y-6 w-full">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Decision selector */}
          <Card className="lg:col-span-1">
            <CardHeader className="space-y-2.5">
              <CardTitle className="flex items-center gap-2"><Search size={14} className="text-primary" />Select Decision</CardTitle>
              <Input
                placeholder="Search by title, workflow, decision..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-8 text-xs"
              />
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="space-y-2">
                  {[1,2,3,4,5].map((i) => <div key={i} className="h-12 rounded-lg shimmer" />)}
                </div>
              ) : filteredDecisions.length === 0 ? (
                <div className="text-center py-10 space-y-2">
                  <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center mx-auto">
                    <Search size={18} className="text-primary/40" />
                  </div>
                  <p className="text-sm text-muted-foreground">No matching decisions.</p>
                </div>
              ) : (
                <div className="space-y-1.5 max-h-[34rem] overflow-y-auto pr-1">
                  {filteredDecisions.slice(0, 60).map((d) => (
                    <button key={d.id} onClick={() => selectDecision(d)}
                      className={`w-full text-left rounded-xl px-3 py-2.5 text-xs transition-all duration-200 border ${
                        selected?.id === d.id
                          ? "bg-blue-50 border-blue-400 shadow-sm"
                          : "hover:bg-slate-50 border-transparent"
                      }`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 truncate">{getDecisionTitle(d)}</span>
                        <Badge variant={d.decision === "AUTO_RESOLVE" ? "success" : "warning"} className="text-[10px] font-mono shrink-0">
                          {d.ccepScore.toFixed(3)}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1">
                        <span className="font-mono">{d.pipelineRun?.type ?? "PIPELINE"}</span>
                        <span>{new Date(d.createdAt).toLocaleDateString()}</span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Explainability panel */}
          <div className="lg:col-span-2 space-y-4">
            {!selected ? (
              <Card>
                <CardContent className="py-16 text-center space-y-3">
                  <div className="size-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto">
                    <BarChart3 size={18} className="text-slate-600" />
                  </div>
                  <p className="text-slate-600 text-sm">Select a decision from the list to see its CCEP breakdown.</p>
                </CardContent>
              </Card>
            ) : (
              <>
                {/* Score Attribution check */}
                {assertionError ? (
                  <div className="flex items-center justify-between gap-2 text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-lg px-3 py-2 animate-fade-in">
                    <span className="inline-flex items-center gap-2"><AlertCircle size={14} />{assertionError}</span>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 animate-fade-in">
                    <span className="inline-flex items-center gap-2">
                      <CheckCircle2 size={14} />
                      Score attribution verified: sum(w₁…w₄) = {selected.ccepScore.toFixed(4)}
                    </span>
                    {selectedRunHref && (
                      <Link href={selectedRunHref} className="font-semibold text-emerald-800 hover:underline inline-flex items-center gap-1 shrink-0">
                        Open Pipeline Run <ArrowRight size={12} />
                      </Link>
                    )}
                  </div>
                )}

                {/* Score header */}
                <Card className="light-card-elevated">
                  <CardContent className="pt-4">
                    <div className="grid grid-cols-3 gap-4">
                      <div className="text-center">
                        <p className="text-3xl font-bold text-primary tabular-nums">{selected.ccepScore.toFixed(4)}</p>
                        <p className="text-xs text-muted-foreground mt-1">CCEP Score</p>
                      </div>
                      <div className="text-center">
                        <p className="text-3xl font-bold font-display">{selected.threshold.toFixed(2)}</p>
                        <p className="text-xs text-muted-foreground mt-1">Threshold</p>
                      </div>
                      <div className="text-center">
                        <Badge variant={selected.decision === "AUTO_RESOLVE" ? "success" : "warning"} className="text-sm px-3 py-1">
                          {selected.decision}
                        </Badge>
                        <p className="text-xs text-muted-foreground mt-1.5">Decision</p>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* Signal breakdown bars */}
                <Card>
                  <CardHeader><CardTitle>Signal Contributions (w1–w4)</CardTitle></CardHeader>
                  <CardContent className="space-y-4">
                    {sb && [
                      { label: "w1 × (1−modelConfidence)", key: "modelConfidenceContribution", weight: settings?.weights.w1, color: "bg-slate-900" },
                      { label: "w2 × historicalErrorRate", key: "historicalErrorRateContribution", weight: settings?.weights.w2, color: "bg-amber-500" },
                      { label: "w3 × min(flags,3)/3", key: "guardrailFlagsContribution", weight: settings?.weights.w3, color: "bg-rose-500" },
                      { label: "w4 × actionReversibility", key: "actionReversibilityContribution", weight: settings?.weights.w4, color: "bg-blue-600" },
                    ].map(({ label, key, weight, color }) => {
                      const val = (sb as Record<string, number>)[key] ?? 0;
                      const maxPossible = weight ?? 0.25;
                      const pct = maxPossible > 0 ? Math.min((val / maxPossible) * 100, 100) : 0;
                      return (
                        <div key={key} className="space-y-1.5">
                          <div className="flex justify-between text-xs">
                            <span className="text-muted-foreground">{label}</span>
                            <span className="font-semibold tabular-nums">{val.toFixed(4)}</span>
                          </div>
                          <div className="h-2 bg-secondary rounded-full overflow-hidden">
                            <div className={`h-full ${color} rounded-full score-bar-fill`} style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                    <div className="flex justify-between text-xs border-t border-border/50 pt-2 font-semibold">
                      <span>Total CCEP Score</span>
                      <span className="text-primary font-display">{selected.ccepScore.toFixed(4)}</span>
                    </div>
                  </CardContent>
                </Card>

                {/* Radar chart */}
                <Card>
                  <CardHeader><CardTitle>Signal Radar</CardTitle></CardHeader>
                  <CardContent>
                    <ResponsiveContainer width="100%" height={220}>
                      <RadarChart data={radarData}>
                        <PolarGrid stroke="rgba(99,102,241,0.10)" />
                        <PolarAngleAxis dataKey="signal" tick={{ fontSize: 11, fill: "#8b93b3" }} />
                        <Radar name="Contribution" dataKey="value" stroke="#1a73e8" fill="#1a73e8" fillOpacity={0.14} strokeWidth={2} />
                        <Tooltip contentStyle={{ background: "#ffffff", border: "1px solid #e2e8f0", borderRadius: "10px", fontSize: 12 }} />
                      </RadarChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>

                {/* Raw signals */}
                <Card>
                  <CardHeader><CardTitle>Raw Signal Values</CardTitle></CardHeader>
                  <CardContent className="grid grid-cols-2 gap-3 text-xs">
                    {[
                      { label: "Model Confidence", value: selected.modelConfidence.toFixed(4) },
                      { label: "Dual Model Agreed", value: selected.dualModelAgreed ? "Yes" : "No" },
                      { label: "Historical Error Rate", value: selected.historicalErrorRate.toFixed(4) },
                      { label: "Guardrail Flags Count", value: String(selected.guardrailFlagsCount) },
                      { label: "Normalized Guardrail", value: selected.normalizedGuardrailScore.toFixed(4) },
                      { label: "Action Reversibility", value: selected.actionReversibilityWeight.toFixed(4) },
                    ].map(({ label, value }) => (
                      <div key={label} className="rounded-xl p-3 bg-slate-50 border border-slate-200">
                        <p className="text-muted-foreground">{label}</p>
                        <p className="font-semibold mt-1 tabular-nums font-display">{value}</p>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              </>
            )}
          </div>
        </div>
      </div>
  );
}
