"use client";
/**
 * PipelinePageShell — shared layout for workflow execution pages.
 * Displays pre-run issue context, clickable live step inspection,
 * AI diagnosis & CCEP resolution breakdown, and SSE stream logs.
 */

import { useRef, useEffect, useState, ReactNode } from "react";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatefulButton } from "@/components/ui/stateful-button";
import { Play, Square, Clock, Terminal, Activity } from "lucide-react";
import { usePipeline, type StepState } from "@/lib/usePipeline";
import { api, type RunPipelinePayload, type HealthStatus } from "@/lib/api";
import { StepExecutionItem, WorkflowResolutionReport } from "@/components/WorkflowInspector";

interface Props {
  title: string;
  icon: ReactNode;
  description: string;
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
  controls,
  issuePreview,
  buildPayload,
  decisionLabel,
}: Props) {
  const { run, stop, streaming, steps, rawLog, result, error } = usePipeline();
  const terminalBodyRef = useRef<HTMLDivElement>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);

  useEffect(() => {
    api.health().then(setHealth).catch(() => {});
  }, []);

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

          <div className="flex flex-wrap gap-2 items-center pt-1">
            <StatefulButton
              size="sm"
              loading={streaming}
              succeeded={Boolean(result && !error && !streaming)}
              loadingLabel="Running Pipeline…"
              onClick={() => run(buildPayload())}
            >
              <Play size={13} className="mr-1.5" />
              Run Pipeline
            </StatefulButton>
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
              <WorkflowResolutionReport result={result} labelFor={labelFor} />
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
