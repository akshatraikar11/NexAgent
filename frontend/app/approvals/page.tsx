"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type Decision } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { SandboxPreview } from "@/components/ui/SandboxPreview";
import { CheckCircle, AlertTriangle, BarChart2, Lock, Search, ArrowRight, RefreshCw } from "lucide-react";

const PIPELINE_ROUTE: Record<string, string> = {
  TICKET_TRIAGE: "/triage",
  INCIDENT_RESPONSE: "/incidents",
  CI_TRIAGE: "/ci",
  BUILD_DEPLOY: "/build-deploy",
  MERGEGATE: "/mergegate",
  KB_SELF_LEARNING: "/knowledge-base",
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildDecisionPreviewHtml(dec: Decision): string {
  const ctx = (dec.pipelineRun?.context ?? {}) as Record<string, unknown>;
  const llmDraft = typeof ctx.llmResponse === "string" && ctx.llmResponse.trim().length > 0
    ? ctx.llmResponse
    : dec.ticket?.description || "No AI-drafted reply recorded for this decision.";
  const workflowType = dec.pipelineRun?.type ?? "PIPELINE";
  const actionType = typeof ctx.actionType === "string" ? ctx.actionType : "escalate_review";
  return [
    `<div style="font-family:monospace;font-size:12px;">`,
    `<div style="margin-bottom:8px;color:#94a3b8;"><strong>Workflow:</strong> ${escapeHtml(String(workflowType))} &nbsp;|&nbsp; <strong>Proposed Action:</strong> ${escapeHtml(actionType)}</div>`,
    `<div style="margin-bottom:6px;color:#cbd5e1;"><strong>Title:</strong> ${escapeHtml(dec.ticket?.title ?? (typeof ctx.ticketTitle === "string" ? ctx.ticketTitle : dec.id))}</div>`,
    `<pre style="white-space:pre-wrap;word-break:break-word;margin:0;color:#e2e8f0;">${escapeHtml(llmDraft)}</pre>`,
    `</div>`,
  ].join("");
}

function getDecisionTitle(dec: Decision): string {
  const ctx = (dec.pipelineRun?.context ?? {}) as Record<string, unknown>;
  return (
    dec.ticket?.title ??
    (typeof ctx.ticketTitle === "string" && ctx.ticketTitle ? ctx.ticketTitle : undefined) ??
    `Decision ${dec.id.slice(0, 12)}…`
  );
}

export default function ApprovalsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";

  const [allDecisions, setAllDecisions] = useState<Decision[]>([]);
  const [tab, setTab] = useState<"pending" | "history">("pending");
  const [search, setSearch] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [overriding, setOverriding] = useState<string | null>(null);
  const [selected, setSelected] = useState<Decision | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    api.decisions
      .list(1, 100)
      .then((d) => {
        setAllDecisions(Array.isArray(d) ? d : []);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  const pendingDecisions = allDecisions.filter(
    (dec) =>
      (dec.decision === "ESCALATE" || dec.decision === "AUTO_RESOLVE_FAILED_VERIFICATION") &&
      (!dec.humanOverrides || dec.humanOverrides.length === 0)
  );

  const historyDecisions = allDecisions.filter(
    (dec) => dec.humanOverrides && dec.humanOverrides.length > 0
  );

  const activeList = (tab === "pending" ? pendingDecisions : historyDecisions).filter((dec) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      getDecisionTitle(dec).toLowerCase().includes(q) ||
      (dec.pipelineRun?.type ?? "").toLowerCase().includes(q) ||
      dec.id.toLowerCase().includes(q)
    );
  });

  async function override(id: string, action: "AUTO_RESOLVE" | "ESCALATE") {
    if (!isAdmin) return;
    setOverriding(id);
    setError("");
    const reason =
      overrideReason.trim() ||
      (action === "AUTO_RESOLVE"
        ? "Approved and resolved after operator review"
        : "Escalation confirmed after operator review");
    try {
      await api.decisions.override(id, action, reason);
      setOverrideReason("");
      load();
      if (selected?.id === id) setSelected(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setOverriding(null);
    }
  }

  const breakdown = selected?.signalBreakdown;
  const selectedRunHref =
    selected?.pipelineRun?.type && selected?.pipelineRunId
      ? `${PIPELINE_ROUTE[selected.pipelineRun.type] ?? "/triage"}?runId=${encodeURIComponent(selected.pipelineRunId)}`
      : null;

  return (
      <div className="space-y-6 w-full">
        {error && <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-600">{error}</div>}

        {/* Role notice for non-admins */}
        {!isAdmin && (
          <div className="flex items-center gap-2.5 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
            <Lock size={15} className="text-amber-600 shrink-0" />
            <p className="text-sm text-amber-700">
              You are viewing as <strong>{user?.role}</strong>. Override actions require <strong>ADMIN</strong> role.
              Contact your administrator to approve escalated tickets.
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => { setTab("pending"); setSelected(null); }}
              className={`px-3.5 h-9 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                tab === "pending"
                  ? "bg-slate-900 text-white border-slate-900"
                  : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
              }`}
            >
              Pending Review ({pendingDecisions.length})
            </button>
            <button
              type="button"
              onClick={() => { setTab("history"); setSelected(null); }}
              className={`px-3.5 h-9 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                tab === "history"
                  ? "bg-slate-900 text-white border-slate-900"
                  : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
              }`}
            >
              Override History ({historyDecisions.length})
            </button>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative w-60">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <Input
                className="pl-8 h-9 text-xs"
                placeholder="Filter by title or pipeline..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Button variant="outline" size="sm" onClick={load}>
              <RefreshCw size={12} className="mr-1.5" />Refresh
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Queue list */}
          <div className="lg:col-span-2 space-y-3">
            {loading ? (
              <div className="space-y-3">
                {[...Array(3)].map((_, i) => <div key={i} className="h-20 bg-secondary rounded-2xl animate-pulse" />)}
              </div>
            ) : activeList.length === 0 ? (
              <Card><CardContent className="py-12 text-center">
                <CheckCircle size={32} className="text-emerald-500 mx-auto mb-2" />
                <p className="text-sm text-muted-foreground">
                  {tab === "pending" ? "No pending approvals. Queue is clear." : "No human overrides recorded yet."}
                </p>
              </CardContent></Card>
            ) : activeList.map((dec) => {
              const latestOverride = dec.humanOverrides?.[0];
              return (
                <div key={dec.id}
                  onClick={() => setSelected(selected?.id === dec.id ? null : dec)}
                  className={`light-card rounded-2xl p-4 cursor-pointer transition-all ${selected?.id === dec.id ? "border-blue-600 ring-1 ring-blue-600/20" : "hover:border-slate-300"}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1.5 flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <AlertTriangle size={14} className={dec.decision === "AUTO_RESOLVE_FAILED_VERIFICATION" ? "text-rose-500 shrink-0" : "text-amber-500 shrink-0"} />
                        <p className="text-sm font-semibold text-foreground truncate">
                          {getDecisionTitle(dec)}
                        </p>
                        {dec.pipelineRun?.type && (
                          <Badge variant="outline" className="text-[10px] font-mono">
                            {dec.pipelineRun.type}
                          </Badge>
                        )}
                        {dec.decision === "AUTO_RESOLVE_FAILED_VERIFICATION" && (
                          <Badge variant="destructive" className="text-[10px]">VERIFICATION FAILED</Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                        <span>CCEP: <span className="text-foreground font-mono font-semibold">{dec.ccepScore.toFixed(4)}</span></span>
                        <span>Threshold: <span className="font-mono">{dec.threshold}</span></span>
                        <span>{new Date(dec.createdAt).toLocaleString()}</span>
                      </div>
                      {latestOverride && (
                        <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded px-2 py-1">
                          Overridden to <strong className="font-mono">{latestOverride.overriddenDecision}</strong> — {latestOverride.reason}
                        </p>
                      )}
                    </div>

                    {/* Override buttons — only for ADMIN on pending tab */}
                    {tab === "pending" && (
                      isAdmin ? (
                        <div className="flex gap-2 shrink-0">
                          <Button size="sm" variant="outline"
                            className="text-emerald-700 border-emerald-200 hover:bg-emerald-50"
                            disabled={overriding === dec.id}
                            onClick={(e) => { e.stopPropagation(); override(dec.id, "AUTO_RESOLVE"); }}>
                            <CheckCircle size={13} className="mr-1" />Approve
                          </Button>
                          <Button size="sm" variant="outline"
                            className="text-amber-700 border-amber-200 hover:bg-amber-50"
                            disabled={overriding === dec.id}
                            onClick={(e) => { e.stopPropagation(); override(dec.id, "ESCALATE"); }}>
                            <AlertTriangle size={13} className="mr-1" />Confirm Escalation
                          </Button>
                        </div>
                      ) : (
                        <div className="shrink-0">
                          <Badge variant="secondary" className="gap-1">
                            <Lock size={10} />Admin only
                          </Badge>
                        </div>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* CCEP signal breakdown panel */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2"><BarChart2 size={14} />Decision Inspector</CardTitle>
                {selectedRunHref && (
                  <Link href={selectedRunHref} className="text-xs font-medium text-blue-600 hover:underline inline-flex items-center gap-1">
                    Run Trace <ArrowRight size={12} />
                  </Link>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {!selected ? (
                <p className="text-sm text-muted-foreground">Click a decision to inspect its CCEP signals, drafted response, and record an override reason.</p>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">CCEP Score</span>
                    <span className="text-lg font-bold text-primary font-mono">{selected.ccepScore.toFixed(4)}</span>
                  </div>
                  <div className="h-px bg-border/50" />
                  {breakdown && [
                    { label: "Model Confidence", key: "modelConfidenceContribution", color: "bg-primary" },
                    { label: "Historical Error Rate", key: "historicalErrorRateContribution", color: "bg-amber-400" },
                    { label: "Guardrail Flags", key: "guardrailFlagsContribution", color: "bg-red-400" },
                    { label: "Action Reversibility", key: "actionReversibilityContribution", color: "bg-amber-600" },
                  ].map(({ label, key, color }) => {
                    const val = (breakdown as Record<string, number>)[key] ?? 0;
                    const pct = selected.ccepScore > 0 ? Math.min(100, (val / selected.ccepScore) * 100) : 0;
                    return (
                      <div key={key} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="text-muted-foreground">{label}</span>
                          <span className="font-mono">{val.toFixed(4)}</span>
                        </div>
                        <div className="h-1.5 bg-secondary rounded-full overflow-hidden">
                          <div className={`h-full ${color} rounded-full`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                  <div className="h-px bg-border/50" />
                  <div className="space-y-1.5 text-xs">
                    <div className="flex justify-between"><span className="text-muted-foreground">Model Confidence</span><span className="font-mono">{selected.modelConfidence.toFixed(3)}</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Dual Model Agreed</span><Badge variant={selected.dualModelAgreed ? "success" : "warning"}>{selected.dualModelAgreed ? "Yes" : "No"}</Badge></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Guardrail Flags</span><span className="font-mono">{selected.guardrailFlagsCount}</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Hist. Error Rate</span><span className="font-mono">{selected.historicalErrorRate.toFixed(3)}</span></div>
                  </div>
                  <div className="h-px bg-border/50" />
                  <SandboxPreview
                    title="AI Drafted Reply Preview"
                    rawHtml={buildDecisionPreviewHtml(selected)}
                    height="200px"
                  />
                  {tab === "pending" && isAdmin && (
                    <div className="space-y-2 pt-1 border-t border-slate-200">
                      <label className="text-xs font-medium text-slate-700 block">Override Reason (logged to Audit Trail)</label>
                      <Input
                        value={overrideReason}
                        onChange={(e) => setOverrideReason(e.target.value)}
                        placeholder="Why are you approving or escalating?"
                        className="text-xs h-8"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          size="sm"
                          className="bg-emerald-600 hover:bg-emerald-700 text-white"
                          disabled={overriding === selected.id}
                          onClick={() => override(selected.id, "AUTO_RESOLVE")}
                        >
                          Approve &amp; Resolve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="text-amber-700 border-amber-300 hover:bg-amber-50"
                          disabled={overriding === selected.id}
                          onClick={() => override(selected.id, "ESCALATE")}
                        >
                          Confirm Escalation
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
  );
}
