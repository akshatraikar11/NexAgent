"use client";
/**
 * PipelinePageShell — shared layout for workflow execution pages.
 * Displays pre-run issue context, clickable live step inspection,
 * AI diagnosis & CCEP resolution breakdown, and SSE stream logs.
 */

import { useRef, useEffect, useState, useCallback, ReactNode } from "react";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatefulButton } from "@/components/ui/stateful-button";
import { Play, Square, Clock, Terminal, Activity, History, CheckCircle2, XCircle, Loader2 } from "lucide-react";
import { usePipeline, type StepState } from "@/lib/usePipeline";
import { api, type RunPipelinePayload, type HealthStatus, type PipelineRunSummary } from "@/lib/api";
import { StepExecutionItem, WorkflowResolutionReport } from "@/components/WorkflowInspector";
import { ActionTakenBanner } from "@/components/ActionTakenBanner";

const PIPELINE_STAGE_FLOWS: Record<RunPipelinePayload["pipelineType"], Array<{ key: string; label: string }>> = {
  TICKET_TRIAGE: [
    { key: "fetch_ticket", label: "Fetch Ticket" },
    { key: "classify_itil", label: "ITIL Matrix" },
    { key: "search_kb", label: "KB Search" },
    { key: "generate_response", label: "Dual-LLM" },
    { key: "run_guardrails", label: "Guardrails" },
    { key: "ccep_evaluate", label: "CCEP Gate" },
    { key: "execute_or_escalate", label: "Dispatch" },
  ],
  INCIDENT_RESPONSE: [
    { key: "parse_alert", label: "Parse Alert" },
    { key: "classify_severity", label: "P0–P3 Sev" },
    { key: "correlate_history", label: "Correlate 90d" },
    { key: "generate_response", label: "Commander LLM" },
    { key: "run_guardrails", label: "Guardrails" },
    { key: "ccep_evaluate", label: "CCEP Gate" },
    { key: "execute_or_escalate", label: "Notify / Page" },
  ],
  CI_TRIAGE: [
    { key: "fetch_ci_run", label: "Fetch CI Run" },
    { key: "fetch_test_history", label: "Flake History" },
    { key: "analyze_failure", label: "Dual-LLM" },
    { key: "run_guardrails", label: "Guardrails" },
    { key: "ccep_evaluate", label: "CCEP Gate" },
    { key: "execute_or_escalate", label: "Retry / Block" },
  ],
  BUILD_DEPLOY: [
    { key: "fetch_build", label: "Fetch Build" },
    { key: "fetch_build_history", label: "Transience" },
    { key: "classify_error", label: "Classify Error" },
    { key: "run_guardrails", label: "Guardrails" },
    { key: "ccep_evaluate", label: "CCEP Gate" },
    { key: "execute_or_escalate", label: "Retry / Alert" },
  ],
  MERGEGATE: [
    { key: "fetch_pr", label: "Fetch PR" },
    { key: "fetch_diff", label: "Scan Diff" },
    { key: "assess_risk", label: "Risk LLM" },
    { key: "run_guardrails", label: "Guardrails" },
    { key: "ccep_evaluate", label: "Preconditions & CCEP" },
    { key: "execute_or_escalate", label: "Merge / Review" },
  ],
  KB_SELF_LEARNING: [
    { key: "extract_solution", label: "Extract Solution" },
    { key: "quality_gate", label: "Quality Gate" },
    { key: "run_guardrails", label: "Guardrails" },
    { key: "ingest_kb", label: "Ingest Chroma" },
  ],
};

interface Props {
  title: string;
  icon: ReactNode;
  description: string;
  pipelineType?: RunPipelinePayload["pipelineType"];
  controls: (args: { disabled: boolean }) => ReactNode;
  /** Optional rich preview of the selected issue, CI trace, build error, or PR diff before clicking Run */
  issuePreview?: ReactNode;
  buildPayload: () => RunPipelinePayload;
  decisionLabel?: (decision: string) => string;
}

export function PipelinePageShell({
  title,
  icon,
  description,
  pipelineType,
  controls,
  issuePreview,
  buildPayload,
  decisionLabel,
}: Props) {
  const { run, stop, loadRun, streaming, steps, rawLog, result, error } = usePipeline();
  const terminalBodyRef = useRef<HTMLDivElement>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [recentRuns, setRecentRuns] = useState<PipelineRunSummary[]>([]);
  const [executeActionsLive, setExecuteActionsLive] = useState(false);

  const resolvedType = pipelineType ?? buildPayload().pipelineType;
  const stageFlow = PIPELINE_STAGE_FLOWS[resolvedType] ?? [];

  const handleRunPipeline = () => {
    const basePayload = buildPayload();
    if (executeActionsLive && basePayload.metadata?.livePublicReadOnly !== true) {
      return run({
        ...basePayload,
        metadata: {
          ...(basePayload.metadata ?? {}),
          executeActions: true,
        },
      });
    }
    return run(basePayload);
  };

  const fetchRecentRuns = useCallback(() => {
    api.pipelines
      .list(resolvedType, 6)
      .then((rows) => setRecentRuns(Array.isArray(rows) ? rows : []))
      .catch(() => {});
  }, [resolvedType]);

  useEffect(() => {
    api.health().then(setHealth).catch(() => {});
    fetchRecentRuns();
    if (typeof window !== "undefined") {
      const targetRunId = new URLSearchParams(window.location.search).get("runId");
      if (targetRunId) {
        loadRun(targetRunId);
      }
    }
  }, [fetchRecentRuns, loadRun]);

  useEffect(() => {
    if (result && !streaming) {
      fetchRecentRuns();
    }
  }, [result, streaming, fetchRecentRuns]);

  useEffect(() => {
    if (terminalBodyRef.current) {
      terminalBodyRef.current.scrollTop = terminalBodyRef.current.scrollHeight;
    }
  }, [rawLog]);

  const labelFor = (d: string) => (decisionLabel ? decisionLabel(d) : d);
  const completedCount = steps.filter((s) => s.status === "COMPLETED").length;

  return (
    <div className="space-y-6 w-full">
      {/* Controls + Issue Preview Card */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            <span className="text-blue-600">{icon}</span>
            {title}
          </CardTitle>
          {health?.executionMode && (
            <span
              className={`text-[11px] font-mono font-semibold uppercase px-2 py-0.5 rounded border ${
                health.executionMode === "shadow"
                  ? "bg-amber-50 text-amber-800 border-amber-200"
                  : "bg-emerald-50 text-emerald-800 border-emerald-200"
              }`}
            >
              Mode: {health.executionMode}
            </span>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-xs text-slate-600">{description}</p>
          {controls({ disabled: streaming })}

          {issuePreview && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2 min-w-0">
              {issuePreview}
            </div>
          )}

          {error && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 animate-fade-in">
              {error}
            </div>
          )}

          <div className="flex flex-wrap gap-3 items-center pt-1">
            <StatefulButton
              size="sm"
              loading={streaming}
              succeeded={Boolean(result && !error && !streaming)}
              loadingLabel="Running Pipeline…"
              onClick={handleRunPipeline}
            >
              <Play size={13} className="mr-1.5" />
              Run Pipeline
            </StatefulButton>
            {health?.executionMode === "shadow" && resolvedType !== "KB_SELF_LEARNING" && (
              <label
                className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md border cursor-pointer select-none transition-colors ${
                  executeActionsLive
                    ? "bg-emerald-50 border-emerald-300 text-emerald-900 font-medium"
                    : "bg-slate-50 border-slate-200 text-slate-700"
                }`}
                title="When server EXECUTION_MODE is unset (shadow), check this to run real host playbooks, Jira transitions, and Slack confirmations for this run."
              >
                <input
                  type="checkbox"
                  checked={executeActionsLive}
                  disabled={streaming}
                  onChange={(e) => setExecuteActionsLive(e.target.checked)}
                  className="accent-emerald-600 rounded"
                />
                <span>Execute Live Actions (bypass Shadow Dry-Run)</span>
              </label>
            )}
            {streaming && (
              <Button size="sm" variant="outline" onClick={stop}>
                <Square size={13} className="mr-1.5" />
                Stop
              </Button>
            )}
            {result && !streaming && (
              <span className="text-xs text-slate-600 font-mono">
                Completed {completedCount}/{steps.length || completedCount} steps
                {result.totalDurationMs !== undefined ? ` in ${result.totalDurationMs}ms` : ""}
              </span>
            )}
          </div>

          {result && !streaming && (
            <ActionTakenBanner
              decision={result.decision}
              stepResults={result.stepResults}
              problem={String(
                (result.stepResults?.fetch_ticket as { title?: string } | undefined)?.title ??
                  (result.stepResults?.parse_alert as { title?: string } | undefined)?.title ??
                  result.ticketId ??
                  "This run"
              )}
            />
          )}

          {/* Visual DAG Stage Progress */}
          {stageFlow.length > 0 && (
            <div className="pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-1.5">
                {stageFlow.map((stage, idx) => {
                  const st = steps.find((s) => s.stepName === stage.key);
                  const status = st?.status;
                  const chipClass =
                    status === "COMPLETED"
                      ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                      : status === "FAILED"
                        ? "bg-rose-50 border-rose-200 text-rose-800"
                        : status === "STARTED" || status === "RETRYING"
                          ? "bg-blue-50 border-blue-300 text-blue-800"
                          : "bg-slate-50 border-slate-200 text-slate-600";
                  return (
                    <div key={stage.key} className="inline-flex items-center gap-1.5">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-mono ${chipClass}`}>
                        {status === "COMPLETED" && <CheckCircle2 size={11} className="text-emerald-600" />}
                        {status === "FAILED" && <XCircle size={11} className="text-rose-600" />}
                        {(status === "STARTED" || status === "RETRYING") && <Loader2 size={11} className="animate-spin text-blue-600" />}
                        <span>{idx + 1}. {stage.label}</span>
                      </span>
                      {idx < stageFlow.length - 1 && <span className="text-slate-300 text-xs">→</span>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Recent Runs History Strip */}
          {recentRuns.length > 0 && (
            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 mr-1">
                <History size={12} />
                Recent runs:
              </span>
              {recentRuns.map((r) => {
                const isActive = result?.runId === r.id;
                const badgeColor =
                  r.decision === "AUTO_RESOLVE"
                    ? "text-emerald-700"
                    : r.decision === "ESCALATE" || r.decision === "AUTO_RESOLVE_FAILED_VERIFICATION"
                      ? "text-amber-700"
                      : "text-slate-600";
                return (
                  <button
                    key={r.id}
                    type="button"
                    disabled={streaming}
                    onClick={() => loadRun(r.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] transition-colors cursor-pointer disabled:opacity-50 ${
                      isActive
                        ? "bg-slate-900 text-white border-slate-900"
                        : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                    }`}
                    title={r.ticketTitle || r.id}
                  >
                    <span className="font-mono">{r.externalTicketId || r.alertId || r.id.slice(0, 6)}</span>
                    <span className={`font-mono font-semibold ${isActive ? "text-blue-200" : badgeColor}`}>
                      {r.ccepScore !== null ? r.ccepScore.toFixed(2) : r.status}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Live Step Execution */}
        <Card className="lg:col-span-5 min-w-0">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <Clock size={14} className="text-blue-600" />
              Live Step Execution
            </CardTitle>
            {steps.length > 0 && (
              <span className="text-[11px] font-mono text-slate-600 tabular-nums">
                {completedCount}/{steps.length} done · Click step to inspect
              </span>
            )}
          </CardHeader>
          <CardContent>
            {steps.length === 0 ? (
              <div className="text-center py-8 space-y-2">
                <div className="w-9 h-9 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto">
                  <Clock size={16} className="text-slate-500" />
                </div>
                <p className="text-sm text-slate-600">
                  {streaming ? "Waiting for first step event…" : "Click Run Pipeline to inspect each execution step…"}
                </p>
              </div>
            ) : (
              <div className="space-y-0.5">
                {steps.map((s: StepState) => (
                  <StepExecutionItem
                    key={s.stepName}
                    step={s}
                    isMockLLM={result?.isMockLLM}
                    healthMockMode={health?.mockMode}
                  />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Resolution & Execution Report */}
        <Card className="lg:col-span-7 min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Activity size={14} className="text-blue-600" />
              Resolution & Execution Breakdown
            </CardTitle>
          </CardHeader>
          <CardContent>
            {result ? (
              <WorkflowResolutionReport
                result={result}
                labelFor={labelFor}
                onConfirmed={() => {
                  if (result.runId) loadRun(result.runId);
                }}
              />
            ) : streaming ? (
              <div className="space-y-3 py-2">
                <p className="text-xs text-slate-600 font-medium">Executing pipeline DAG steps and computing CCEP decision…</p>
                {[85, 65, 75].map((w, i) => (
                  <div key={i} className="h-5 rounded shimmer" style={{ width: `${w}%` }} />
                ))}
              </div>
            ) : (
              <div className="text-center py-8 space-y-2">
                <div className="size-9 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto">
                  <Activity size={16} className="text-slate-600" />
                </div>
                <p className="text-sm text-slate-600">
                  No execution report yet — run the workflow to inspect how the issue is diagnosed and solved.
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* SSE Event Stream */}
      <Card className="overflow-hidden">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Terminal size={14} className="text-slate-700" />
            Live SSE Event Stream
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="terminal mx-4 mb-4">
            <div className="terminal-header">
              <div className="terminal-dot bg-rose-500" />
              <div className="terminal-dot bg-amber-500" />
              <div className="terminal-dot bg-emerald-500" />
              <span className="text-[11px] text-slate-600 ms-2 font-mono font-medium">nexagent-sse</span>
            </div>
            <div ref={terminalBodyRef} className="terminal-body h-40 overflow-y-auto space-y-0.5">
              {rawLog.length === 0 ? (
                <p className="text-slate-600">$ awaiting pipeline execution…</p>
              ) : (
                rawLog.map((line, i) => {
                  const cls = line.includes("COMPLETED") || line.includes("Squash-merged") || line.includes("retried") || line.includes("Auto-Resolved")
                    ? "terminal-line-completed"
                    : line.includes("FAILED") || line.includes("Escalated") || line.includes("Regression")
                      ? "terminal-line-failed"
                      : line.includes("STARTED") || line.includes("Shadow")
                        ? "terminal-line-started"
                        : line.includes("RETRY")
                          ? "terminal-line-retrying"
                          : "";
                  return (
                    <div key={i} className={`${cls || "text-slate-800"} break-words`}>
                      <span className="text-slate-500 me-2 select-none tabular-nums">
                        {String(i + 1).padStart(2, "0")}
                      </span>
                      {line}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
