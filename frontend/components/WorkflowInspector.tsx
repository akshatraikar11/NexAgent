"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import {
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  XCircle,
  ShieldCheck,
  AlertTriangle,
  Cpu,
  BookOpen,
  Scale,
  Wrench,
  Eye,
} from "lucide-react";
import type { StepState, PipelineResult } from "@/lib/usePipeline";

const STATUS_CONFIG: Record<string, { color: string; dotColor: string }> = {
  STARTED:   { color: "text-blue-700",    dotColor: "bg-blue-500" },
  COMPLETED: { color: "text-emerald-700", dotColor: "bg-emerald-500" },
  RETRYING:  { color: "text-amber-700",   dotColor: "bg-amber-500" },
  FAILED:    { color: "text-red-700",     dotColor: "bg-red-500" },
};

const LLM_STEPS = new Set([
  "generate_response",
  "generate_plan",
  "dual_llm_consensus",
  "analyze_failure",
  "classify_error",
  "assess_risk",
]);

function asRecord(val: unknown): Record<string, unknown> | null {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return null;
}

function formatInlineSegments(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={i} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={i} className="font-mono text-[11px] px-1 py-0.5 rounded bg-white border border-blue-200/80 text-slate-900">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

function FormattedDiagnosis({ text }: { text: string }) {
  const lines = text
    .split(/\r?\n/)
    .filter((line) => !/^\s*CONFIDENCE\s*:\s*[0-9.]+\s*$/i.test(line));

  return (
    <div className="text-xs text-slate-800 bg-blue-50/50 border border-blue-200/80 rounded-md p-3 space-y-1.5 leading-relaxed break-words">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} className="h-1" />;
        const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
        if (headingMatch) {
          return (
            <div key={idx} className="font-semibold text-slate-900 pt-1 first:pt-0">
              {formatInlineSegments(headingMatch[1])}
            </div>
          );
        }
        const bulletMatch = line.match(/^[-*]\s+(.+)$/);
        if (bulletMatch) {
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-1">
              <span className="text-blue-600 mt-1 text-[10px]">•</span>
              <span className="min-w-0 flex-1">{formatInlineSegments(bulletMatch[1])}</span>
            </div>
          );
        }
        return <p key={idx}>{formatInlineSegments(line)}</p>;
      })}
    </div>
  );
}

function sanitizeStepPayload(data: unknown): unknown {
  if (Array.isArray(data)) return data;
  const rec = asRecord(data);
  if (!rec) return data;
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rec)) {
    if (key === "log" || value === undefined) continue;
    filtered[key] = value;
  }
  return filtered;
}

export function StepExecutionItem({
  step,
  isMockLLM,
  healthMockMode,
}: {
  step: StepState;
  isMockLLM?: boolean;
  healthMockMode?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const cfg = STATUS_CONFIG[step.status] ?? { color: "text-slate-700", dotColor: "bg-slate-400" };
  const hasPayload = step.data !== undefined && step.data !== null;
  const showMock = isMockLLM ?? healthMockMode ?? false;

  return (
    <div className="border-b border-slate-200/80 last:border-0">
      <button
        type="button"
        onClick={() => hasPayload && setExpanded((prev) => !prev)}
        className={`w-full text-left flex items-start justify-between gap-2 py-2.5 px-2.5 rounded-lg transition-colors ${
          hasPayload ? "hover:bg-slate-50 cursor-pointer" : "cursor-default"
        }`}
      >
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <div className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${cfg.dotColor} ${step.status === "STARTED" ? "animate-pulse" : ""}`} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-mono font-semibold text-slate-900">{step.stepName}</span>
              {LLM_STEPS.has(step.stepName) && (
                showMock ? (
                  <span className="text-[10px] font-mono font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                    MOCK LLM
                  </span>
                ) : (
                  <span className="text-[10px] font-mono font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                    LIVE LLM
                  </span>
                )
              )}
            </div>
            {step.summary && (
              <p className="text-xs text-slate-700 mt-0.5 break-words leading-snug">{step.summary}</p>
            )}
            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
              {new Date(step.timestamp).toLocaleTimeString()}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 pt-0.5">
          {step.latencyMs !== undefined && (
            <span className="text-xs text-slate-600 font-mono tabular-nums">{step.latencyMs}ms</span>
          )}
          <span className={`text-xs font-semibold ${cfg.color}`}>{step.status}</span>
          {hasPayload && (
            <span className="text-slate-500">
              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </span>
          )}
        </div>
      </button>

      {expanded && hasPayload && (
        <div className="mx-2.5 mb-2.5 rounded-lg bg-slate-50 border border-slate-200 p-2.5 text-xs min-w-0">
          <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
            Step Output Payload
          </div>
          <pre className="font-mono text-[11px] text-slate-800 whitespace-pre-wrap break-words max-h-56 overflow-y-auto leading-relaxed">
            {JSON.stringify(sanitizeStepPayload(step.data), null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}

interface ExtractedIssueContext {
  heading?: string;
  badges: Array<{ label: string; value: string }>;
  details?: string;
  listItems?: string[];
  codeBlock?: string;
}

function extractIssueContext(stepResults: Record<string, unknown>): ExtractedIssueContext | null {
  const ticket = asRecord(stepResults.fetch_ticket);
  if (ticket) {
    return {
      heading: `${String(ticket.key ?? "Ticket")}: ${String(ticket.title ?? "")}`,
      badges: [
        ticket.category ? { label: "Category", value: String(ticket.category) } : null,
        ticket.priority ? { label: "Priority", value: String(ticket.priority) } : null,
        ticket.reporter ? { label: "Reporter", value: String(ticket.reporter) } : null,
      ].filter(Boolean) as Array<{ label: string; value: string }>,
      details: ticket.description ? String(ticket.description) : undefined,
    };
  }

  const ci = asRecord(stepResults.fetch_ci_run);
  if (ci) {
    return {
      heading: `${String(ci.runId ?? "CI Run")} — ${String(ci.workflowName ?? "")}`,
      badges: [
        ci.branch ? { label: "Branch", value: String(ci.branch) } : null,
        ci.totalTests !== undefined ? { label: "Tests", value: `${ci.passedTests ?? 0}/${ci.totalTests} passed` } : null,
        ci.triggeredBy ? { label: "Trigger", value: String(ci.triggeredBy) } : null,
      ].filter(Boolean) as Array<{ label: string; value: string }>,
      listItems: Array.isArray(ci.failedTests) ? ci.failedTests.map(String) : undefined,
      codeBlock: ci.errorLogs ? String(ci.errorLogs) : undefined,
    };
  }

  const build = asRecord(stepResults.fetch_build);
  if (build) {
    return {
      heading: `${String(build.buildId ?? "Build")} — ${String(build.workflow ?? "")}`,
      badges: [
        build.environment ? { label: "Env", value: String(build.environment) } : null,
        build.branch ? { label: "Branch", value: String(build.branch) } : null,
        build.errorType ? { label: "Class", value: String(build.errorType) } : null,
        build.duration !== undefined ? { label: "Duration", value: `${build.duration}s` } : null,
      ].filter(Boolean) as Array<{ label: string; value: string }>,
      codeBlock: build.errorMessage ? String(build.errorMessage) : undefined,
    };
  }

  const pr = asRecord(stepResults.fetch_pr);
  if (pr) {
    return {
      heading: `PR #${String(pr.prNumber ?? "")}: ${String(pr.title ?? "")}`,
      badges: [
        pr.author ? { label: "Author", value: String(pr.author) } : null,
        pr.branch && pr.baseBranch ? { label: "Branch", value: `${pr.branch} -> ${pr.baseBranch}` } : null,
        pr.ciStatus ? { label: "CI", value: String(pr.ciStatus) } : null,
        pr.filesChanged !== undefined
          ? { label: "Diff", value: `${pr.filesChanged} files (+${pr.additions ?? 0}/-${pr.deletions ?? 0})` }
          : null,
      ].filter(Boolean) as Array<{ label: string; value: string }>,
      details: pr.description ? String(pr.description) : undefined,
      listItems: Array.isArray(pr.touchedModules) ? pr.touchedModules.map(String) : undefined,
      codeBlock: asRecord(stepResults.fetch_diff)?.diffPreview
        ? String(asRecord(stepResults.fetch_diff)?.diffPreview)
        : undefined,
    };
  }

  const alert = asRecord(stepResults.parse_alert);
  if (alert) {
    return {
      heading: `${String(alert.alertId ?? "Alert")}: ${String(alert.title ?? "")}`,
      badges: [
        alert.service ? { label: "Service", value: String(alert.service) } : null,
        alert.environment ? { label: "Env", value: String(alert.environment) } : null,
        alert.severity ? { label: "Alert Sev", value: String(alert.severity) } : null,
        alert.errorCount !== undefined ? { label: "Errors", value: String(alert.errorCount) } : null,
      ].filter(Boolean) as Array<{ label: string; value: string }>,
      details: alert.description ? String(alert.description) : undefined,
    };
  }

  return null;
}

export function WorkflowResolutionReport({
  result,
  labelFor,
}: {
  result: PipelineResult;
  labelFor: (decision: string) => string;
}) {
  const stepResults = result.stepResults ?? {};
  const execStep = asRecord(stepResults.execute_or_escalate);
  const ccepStep = asRecord(stepResults.ccep_evaluate);
  const guardStep = asRecord(stepResults.run_guardrails);
  const diffStep = asRecord(stepResults.fetch_diff);
  const itilStep = asRecord(stepResults.classify_itil) ?? asRecord(stepResults.classify_severity);
  const correlateStep = asRecord(stepResults.correlate_history);
  const kbMatches = Array.isArray(stepResults.search_kb) ? stepResults.search_kb : [];
  const llmStep =
    asRecord(stepResults.generate_response) ??
    asRecord(stepResults.analyze_failure) ??
    asRecord(stepResults.classify_error) ??
    asRecord(stepResults.assess_risk);

  const issueContext = extractIssueContext(stepResults);
  const breakdown =
    asRecord(result.signalBreakdown) ?? asRecord(ccepStep?.signalBreakdown);
  const preconditions = asRecord(ccepStep?.preconditions);

  const llmText =
    result.llmResponse ??
    (typeof llmStep?.response === "string" ? llmStep.response : undefined) ??
    (typeof llmStep?.geminiText === "string" ? llmStep.geminiText : undefined);

  const isShadowEvaluated =
    result.executionMode === "shadow" || execStep?.action === "SHADOW_MODE_EVALUATED";

  const activeThreshold = result.threshold ?? 0.32;
  const guardrailFlagsList: string[] = [];
  if (Array.isArray(guardStep?.flags)) {
    for (const f of guardStep.flags) {
      const rec = asRecord(f);
      if (rec) guardrailFlagsList.push(`${String(rec.category)}:${String(rec.patternName)}`);
    }
  }
  if (Array.isArray(diffStep?.flags)) {
    for (const f of diffStep.flags) {
      const rec = asRecord(f);
      if (rec) guardrailFlagsList.push(`DIFF:${String(rec.category)}:${String(rec.patternName)}`);
    }
  }

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Shadow Mode / Execution Reality Callout */}
      {isShadowEvaluated && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold">
            <Eye size={14} className="text-amber-700 shrink-0" />
            <span>Shadow Mode Active — Evaluated Without Side Effects</span>
          </div>
          <p className="text-amber-800 leading-relaxed">
            NexAgent scored this run as <strong className="font-mono">{String(execStep?.shadowOutcome ?? result.decision)}</strong>,
            logged the full reasoning below, and safely held back real Jira, GitHub, Slack, and Host mutations.
            Switch Execution Mode to <span className="font-mono font-semibold">Auto</span> in Settings to execute live actions.
          </p>
        </div>
      )}

      {/* Core Decision Summary */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
        <div className="flex justify-between items-center gap-2">
          <span className="text-xs font-medium text-slate-600">Final Decision</span>
          <Badge
            variant={
              result.decision === "AUTO_RESOLVE"
                ? "success"
                : result.decision === "AUTO_RESOLVE_FAILED_VERIFICATION"
                  ? "destructive"
                  : "warning"
            }
          >
            {result.decision === "AUTO_RESOLVE_FAILED_VERIFICATION"
              ? "VERIFICATION FAILED — ESCALATED"
              : labelFor(result.decision)}
          </Badge>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs pt-1 border-t border-slate-200/80">
          <div>
            <span className="text-slate-500 block">CCEP Score</span>
            <span className="font-bold tabular-nums text-slate-900 text-base">{result.ccepScore.toFixed(4)}</span>
          </div>
          <div>
            <span className="text-slate-500 block">LLM Engine</span>
            {result.isMockLLM !== false ? (
              <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-amber-800 mt-0.5">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                MOCK FIXTURE
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-emerald-800 mt-0.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                LIVE GEMINI
              </span>
            )}
          </div>
          <div>
            <span className="text-slate-500 block">Run Timing</span>
            <span className="font-mono font-semibold text-slate-800 tabular-nums mt-0.5 block">
              {result.totalDurationMs !== undefined ? `${result.totalDurationMs}ms` : result.status}
            </span>
          </div>
        </div>

        {/* Visual Score Bar */}
        <div className="space-y-1 pt-1">
          <div className="flex justify-between text-[11px] text-slate-600 tabular-nums">
            <span>CCEP Risk Score ({result.ccepScore.toFixed(4)})</span>
            <span>Escalate Threshold ({activeThreshold.toFixed(2)})</span>
          </div>
          <div className="h-2 bg-slate-200 rounded-full overflow-hidden relative">
            <div
              className={`h-full rounded-full score-bar-fill ${
                result.decision === "AUTO_RESOLVE" ? "bg-emerald-600" : "bg-amber-500"
              }`}
              style={{ width: `${Math.min(result.ccepScore * 100, 100)}%` }}
            />
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-slate-900"
              style={{ left: `${Math.min(activeThreshold * 100, 100)}%` }}
            />
          </div>
        </div>
      </div>

      {/* 1. Inspected Issue / Artifact */}
      {issueContext && (
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
            <AlertTriangle size={13} className="text-blue-600 shrink-0" />
            <span>1. Issue / Artifact Inspected</span>
          </div>
          {issueContext.heading && (
            <p className="text-xs font-medium text-slate-800 break-words">{issueContext.heading}</p>
          )}
          {issueContext.badges.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {issueContext.badges.map((b) => (
                <span
                  key={b.label}
                  className="text-[11px] bg-slate-100 border border-slate-200 text-slate-700 px-2 py-0.5 rounded font-mono"
                >
                  {b.label}: <strong className="text-slate-900">{b.value}</strong>
                </span>
              ))}
            </div>
          )}
          {issueContext.details && (
            <p className="text-xs text-slate-700 leading-relaxed break-words">{issueContext.details}</p>
          )}
          {issueContext.listItems && issueContext.listItems.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {issueContext.listItems.map((item) => (
                <span key={item} className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200">
                  {item}
                </span>
              ))}
            </div>
          )}
          {issueContext.codeBlock && (
            <pre className="text-[11px] font-mono bg-slate-50 border border-slate-200 rounded p-2 text-slate-800 whitespace-pre-wrap break-words max-h-32 overflow-y-auto">
              {issueContext.codeBlock}
            </pre>
          )}
        </div>
      )}

      {/* 2. AI Diagnosis, ITIL/Severity & KB Runbooks */}
      {(llmText || itilStep || kbMatches.length > 0 || correlateStep) && (
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
              <Cpu size={13} className="text-blue-600 shrink-0" />
              <span>2. AI Diagnosis & Recommended Resolution</span>
            </div>
            {llmStep && typeof llmStep.modelConfidence === "number" && (
              <span className="text-[11px] font-mono text-slate-600 tabular-nums">
                Conf {(llmStep.modelConfidence * 100).toFixed(0)}%
                {typeof llmStep.cosineSimilarity === "number" && ` · Cosine ${llmStep.cosineSimilarity.toFixed(2)}`}
              </span>
            )}
          </div>

          {itilStep && (
            <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5">
              <span className="font-semibold text-slate-900">
                Severity {String(itilStep.severity ?? "P2")}
              </span>
              {itilStep.responseTimeTarget ? ` · Target ${String(itilStep.responseTimeTarget)}` : ""}
              {itilStep.rationale ? ` — ${String(itilStep.rationale)}` : ""}
            </div>
          )}

          {correlateStep && typeof correlateStep.correlatedSummary === "string" && (
            <p className="text-xs text-slate-700">{correlateStep.correlatedSummary}</p>
          )}

          {llmText && <FormattedDiagnosis text={llmText} />}

          {kbMatches.length > 0 && (
            <div className="space-y-1 pt-1">
              <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-700">
                <BookOpen size={12} className="text-blue-600" />
                <span>Matched Knowledge Base Runbooks ({kbMatches.length})</span>
              </div>
              {kbMatches.slice(0, 2).map((m, idx) => {
                const match = asRecord(m);
                if (!match) return null;
                return (
                  <div key={idx} className="text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded px-2 py-1">
                    <span className="font-mono font-semibold text-blue-700 mr-1.5">
                      {typeof match.score === "number" ? `${(match.score * 100).toFixed(0)}%` : "KB"}
                    </span>
                    {String(match.content ?? "").slice(0, 180)}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 3. CCEP Math, Guardrails & Merge Preconditions */}
      {(breakdown || preconditions || guardrailFlagsList.length > 0) && (
        <div className="rounded-lg border border-slate-200 p-3 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
            <Scale size={13} className="text-blue-600 shrink-0" />
            <span>3. Risk Scoring & Safety Checks</span>
          </div>

          {breakdown && (
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="bg-slate-50 border border-slate-200 rounded p-2">
                <span className="text-slate-500 block">Uncertainty (w₁·(1-conf))</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  +{Number(breakdown.modelConfidenceContribution ?? 0).toFixed(4)}
                </span>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded p-2">
                <span className="text-slate-500 block">History Overrides (w₂·err)</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  +{Number(breakdown.historicalErrorRateContribution ?? 0).toFixed(4)}
                </span>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded p-2">
                <span className="text-slate-500 block">Guardrails (w₃·flags)</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  +{Number(breakdown.guardrailFlagsContribution ?? 0).toFixed(4)}
                </span>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded p-2">
                <span className="text-slate-500 block">Action Blast Radius (w₄·rev)</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  +{Number(breakdown.actionReversibilityContribution ?? 0).toFixed(4)}
                </span>
              </div>
            </div>
          )}

          {preconditions && (
            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-slate-700">Deterministic Merge Preconditions</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[11px]">
                {[
                  ["requiredChecksGreen", "CI Checks Green"],
                  ["zeroGuardrailFlags", "Zero Guardrail Flags"],
                  ["boundedDiffSize", "Bounded Diff Size"],
                  ["targetBranchUnprotected", "Unprotected Branch"],
                  ["inputPassedPreLlmScreen", "Prompt Injection Clean"],
                ].map(([key, label]) => {
                  const passed = Boolean(preconditions[key]);
                  return (
                    <div
                      key={key}
                      className={`flex items-center gap-1.5 px-2 py-1 rounded border ${
                        passed
                          ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                          : "bg-red-50 border-red-200 text-red-800"
                      }`}
                    >
                      {passed ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                      <span>{label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-start gap-1.5 text-[11px] text-slate-700 pt-0.5">
            <ShieldCheck size={13} className={guardrailFlagsList.length > 0 ? "text-red-600 mt-0.5 shrink-0" : "text-emerald-600 mt-0.5 shrink-0"} />
            <div className="min-w-0">
              {guardrailFlagsList.length === 0 ? (
                <span>Guardrails: 0 PII, secret, or injection flags detected.</span>
              ) : (
                <span>
                  Flagged ({guardrailFlagsList.length}):{" "}
                  <span className="font-mono text-red-700 break-words">{guardrailFlagsList.join(", ")}</span>
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 4. Action Executed / Escalated + Host Remediation Telemetry */}
      {(execStep || result.liveHostTelemetry) && (
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
              <Wrench size={13} className="text-blue-600 shrink-0" />
              <span>4. Action Executed</span>
            </div>
            {typeof execStep?.action === "string" && (
              <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-800">
                {execStep.action}
              </span>
            )}
          </div>

          {typeof execStep?.log === "string" && (
            <p className="text-xs text-slate-800 break-words">{execStep.log}</p>
          )}
          {typeof execStep?.escalationReason === "string" && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
              Escalation reason: {execStep.escalationReason}
            </p>
          )}
          {typeof execStep?.pdIncidentId === "string" && (
            <p className="text-[11px] font-mono text-slate-700">PagerDuty Incident: {execStep.pdIncidentId}</p>
          )}

          {result.liveHostTelemetry && (() => {
            const tele = result.liveHostTelemetry;
            const verified = Boolean(tele.executed && tele.dnsFlushed && tele.gatewayPing);
            return (
              <div
                className={`p-3 border rounded-lg space-y-2 ${
                  verified ? "bg-emerald-50 border-emerald-200" : "bg-red-50 border-red-200"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className={`text-xs font-semibold ${verified ? "text-emerald-800" : "text-red-800"}`}>
                    {verified
                      ? `Host Remediation Verified (${tele.platform})`
                      : `Host Remediation Escalated (${tele.platform})`}
                  </span>
                  <span className="text-[11px] font-mono text-slate-700 bg-white px-2 py-0.5 rounded border border-slate-200 tabular-nums">
                    {tele.durationMs}ms
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-xs">
                  <div className="bg-white p-1.5 rounded border border-slate-200">
                    <p className="text-[10px] text-slate-500 uppercase font-mono">Service Status</p>
                    <p className="font-semibold text-slate-900">{tele.serviceStatus || "unknown"}</p>
                  </div>
                  <div className="bg-white p-1.5 rounded border border-slate-200">
                    <p className="text-[10px] text-slate-500 uppercase font-mono">DNS Cache</p>
                    <p className={`font-semibold ${tele.dnsFlushed ? "text-emerald-700" : "text-red-700"}`}>
                      {tele.dnsFlushed ? "Flushed & Refreshed" : "Skipped / Failed"}
                    </p>
                  </div>
                  <div className="bg-white p-1.5 rounded border border-slate-200">
                    <p className="text-[10px] text-slate-500 uppercase font-mono">Gateway</p>
                    <p className={`font-semibold ${tele.gatewayPing ? "text-emerald-700" : "text-red-700"}`}>
                      {tele.gatewayPing ? "Reachable" : "Unreachable"}
                    </p>
                  </div>
                  <div className="bg-white p-1.5 rounded border border-slate-200">
                    <p className="text-[10px] text-slate-500 uppercase font-mono">Gate</p>
                    <p className={`font-semibold ${verified ? "text-emerald-700" : "text-red-700"}`}>
                      {verified ? "Passed" : "Escalated"}
                    </p>
                  </div>
                </div>
                <p className="text-[11px] font-mono text-slate-800 bg-white/80 p-2 rounded border border-slate-200 break-words">
                  {tele.summary}
                </p>
              </div>
            );
          })()}
        </div>
      )}

      <div className="flex justify-between items-center text-[11px] text-slate-500 pt-1 border-t border-slate-200">
        <span>Run ID</span>
        <span className="font-mono">{result.runId}</span>
      </div>
    </div>
  );
}
