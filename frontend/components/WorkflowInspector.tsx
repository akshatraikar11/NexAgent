"use client";

import { useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api";
import { ActionTakenBanner } from "@/components/ActionTakenBanner";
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
  Copy,
  ArrowRight,
  Sparkles,
  Radio,
  GitBranch,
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
  onConfirmed,
}: {
  result: PipelineResult;
  labelFor: (decision: string) => string;
  onConfirmed?: () => void;
}) {
  const [kbSaveState, setKbSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [kbSaveMsg, setKbSaveMsg] = useState("");
  const [copied, setCopied] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [localConfirm, setLocalConfirm] = useState<{ resolved: boolean; note: string } | null>(null);
  const [confirmErr, setConfirmErr] = useState("");

  const stepResults = result.stepResults ?? {};
  const execStep = asRecord(stepResults.execute_or_escalate);
  const ccepStep = asRecord(stepResults.ccep_evaluate);
  const guardStep = asRecord(stepResults.run_guardrails);
  const diffStep = asRecord(stepResults.fetch_diff);
  const itilStep = asRecord(stepResults.classify_itil) ?? asRecord(stepResults.classify_severity);
  const classifyErrStep = asRecord(stepResults.classify_error);
  const correlateStep = asRecord(stepResults.correlate_history);
  const cmdbImpact = asRecord(execStep?.cmdbImpact) ?? asRecord(itilStep?.cmdbImpact) ?? asRecord(classifyErrStep?.cmdbImpact);
  const jiraTransition = asRecord(execStep?.jiraTransitionResult);
  const kbQualityStep = asRecord(stepResults.quality_gate);
  const kbIngestStep = asRecord(stepResults.ingest_kb);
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
    execStep?.action === "SHADOW_MODE_EVALUATED" ||
    (!execStep && result.executionMode === "shadow");
  const isLivePublicDryRun = execStep?.action === "LIVE_PUBLIC_DRY_RUN_EVALUATED";
  const isMcpTargetExecuted =
    execStep?.transport === "MCP" &&
    (execStep?.verifiedMutation === true ||
      String(execStep?.action ?? "").includes("RESOLVED") ||
      String(execStep?.action ?? "").includes("MERGED") ||
      String(execStep?.action ?? "").includes("RETRIED"));

  const activeThreshold = result.threshold ?? 0.32;
  const isEscalated =
    result.decision === "ESCALATE" || result.decision === "AUTO_RESOLVE_FAILED_VERIFICATION";

  const handoffLinks: Array<{ href: string; label: string; tone?: "primary" | "default" }> = [];
  if (result.pipelineType === "MERGEGATE") {
    const pr = asRecord(stepResults.fetch_pr);
    const branch = String(pr?.branch ?? "main");
    if (pr?.ciStatus === "failure" || result.decision !== "AUTO_RESOLVE") {
      handoffLinks.push({
        href: `/ci?branch=${encodeURIComponent(branch)}&workflow=ci.yml`,
        label: "Investigate CI Failure",
        tone: "primary",
      });
    }
    handoffLinks.push({
      href: `/build-deploy?branch=${encodeURIComponent(branch)}&workflow=deploy.yml`,
      label: "Handoff to Build & Deploy",
      tone: result.decision === "AUTO_RESOLVE" ? "primary" : "default",
    });
  } else if (result.pipelineType === "CI_TRIAGE") {
    const ci = asRecord(stepResults.fetch_ci_run);
    const branch = String(ci?.branch ?? "main");
    const wf = String(ci?.workflowName ?? "ci.yml");
    if (result.decision === "AUTO_RESOLVE") {
      handoffLinks.push({
        href: `/build-deploy?branch=${encodeURIComponent(branch)}&workflow=${encodeURIComponent(wf)}`,
        label: "Verify Build & Deploy",
        tone: "primary",
      });
    } else {
      handoffLinks.push({
        href: `/mergegate?branch=${encodeURIComponent(branch)}`,
        label: "Inspect PR in MergeGate",
        tone: "primary",
      });
    }
    handoffLinks.push({
      href: `/incidents?alertId=${encodeURIComponent(String(ci?.runId ?? "CI-REG"))}&title=${encodeURIComponent(`CI Regression: ${wf}`)}&desc=${encodeURIComponent(String(ci?.errorLogs ?? "").slice(0, 260))}&severity=P2`,
      label: "Open Incident Alert",
    });
  } else if (result.pipelineType === "BUILD_DEPLOY") {
    const build = asRecord(stepResults.fetch_build);
    const branch = String(build?.branch ?? "main");
    const wf = String(build?.workflow ?? "deploy.yml");
    const env = String(build?.environment ?? "staging");
    handoffLinks.push({
      href: `/incidents?alertId=${encodeURIComponent(String(build?.buildId ?? "DEPLOY-ERR"))}&title=${encodeURIComponent(`Deploy Failure: ${wf} [${env}]`)}&desc=${encodeURIComponent(String(build?.errorMessage ?? "").slice(0, 260))}&severity=${env === "production" ? "P0" : "P1"}`,
      label: "Escalate to Incident Response",
      tone: isEscalated || env === "production" ? "primary" : "default",
    });
    handoffLinks.push({
      href: `/ci?branch=${encodeURIComponent(branch)}&workflow=${encodeURIComponent(wf)}`,
      label: "Inspect Upstream CI",
    });
  } else if (result.pipelineType === "INCIDENT_RESPONSE") {
    const alert = asRecord(stepResults.parse_alert);
    const alertTitle = String(alert?.title ?? "Production Incident");
    const alertDesc = `${String(alert?.description ?? "")}${llmText ? `\n\nDiagnosis: ${llmText.slice(0, 200)}` : ""}`.slice(0, 320);
    handoffLinks.push({
      href: `/triage?key=${encodeURIComponent(String(alert?.alertId ?? "INC-RCA"))}&title=${encodeURIComponent(`Post-Incident RCA: ${alertTitle}`)}&desc=${encodeURIComponent(alertDesc)}&category=INFRASTRUCTURE`,
      label: "Open Follow-Up RCA Ticket",
      tone: "primary",
    });
    handoffLinks.push({
      href: "/correlation",
      label: "Inspect Correlation",
    });
  } else if (result.pipelineType === "TICKET_TRIAGE") {
    const ticket = asRecord(stepResults.fetch_ticket);
    const cat = String(ticket?.category ?? "");
    if (isEscalated || cat === "INFRASTRUCTURE" || cat === "SECURITY") {
      handoffLinks.push({
        href: `/incidents?alertId=${encodeURIComponent(String(ticket?.key ?? "TKT-INC"))}&title=${encodeURIComponent(String(ticket?.title ?? "Escalated Infrastructure Ticket"))}&desc=${encodeURIComponent(String(ticket?.description ?? "").slice(0, 260))}&severity=P2`,
        label: "Escalate to Incident Response",
        tone: "primary",
      });
    }
    handoffLinks.push({
      href: "/workflows",
      label: "Value Stream Map",
    });
  }
  const canPromoteToKb =
    result.decision === "AUTO_RESOLVE" &&
    result.pipelineType !== "KB_SELF_LEARNING" &&
    Boolean(llmText && llmText.trim().length >= 10);

  async function handleSaveToKb() {
    if (!llmText || kbSaveState === "saving" || kbSaveState === "saved") return;
    setKbSaveState("saving");
    setKbSaveMsg("");
    try {
      await api.pipelines.run({
        pipelineType: "KB_SELF_LEARNING",
        ticketId: result.ticketId,
        llmResponse: llmText,
        metadata: { sourceRunId: result.runId },
      });
      setKbSaveState("saved");
      setKbSaveMsg("Queued KB Self-Learning ingestion.");
    } catch (e) {
      setKbSaveState("error");
      setKbSaveMsg(e instanceof Error ? e.message : String(e));
    }
  }

  function handleCopySummary() {
    const summaryText = [
      `Run ID: ${result.runId}`,
      `Pipeline: ${result.pipelineType ?? "PIPELINE"}`,
      `Decision: ${result.decision} (${labelFor(result.decision)})`,
      `CCEP Score: ${result.ccepScore.toFixed(4)} (threshold ${activeThreshold.toFixed(2)})`,
      llmText ? `\nDiagnosis:\n${llmText}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    navigator.clipboard.writeText(summaryText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  }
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
      {/* MCP Live Customer Website Reality Callout */}
      {isMcpTargetExecuted && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50/80 p-3 text-xs text-emerald-950 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold">
              <CheckCircle2 size={14} className="text-emerald-700 shrink-0" />
              <span>Executed Live via MCP (`{String(execStep?.mcpTool ?? "target_mcp")}`)</span>
            </div>
            <Link
              href="/customer-site"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 hover:underline"
            >
              Verify on ShopPulse Website
              <ArrowRight size={11} />
            </Link>
          </div>
          <p className="text-emerald-900 leading-relaxed">
            {String(execStep?.log ?? "Applied directly on the ShopPulse Customer Website target over @modelcontextprotocol/sdk.")}
          </p>
        </div>
      )}

      {/* Live Public Dry-Run Reality Callout */}
      {isLivePublicDryRun && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/80 p-3 text-xs text-blue-900 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold">
            <Radio size={14} className="text-blue-700 shrink-0" />
            <span>Live Public Feed Dry-Run — Third-Party Writes Held</span>
          </div>
          <p className="text-blue-800 leading-relaxed">
            NexAgent ingested real external operational data, evaluated{" "}
            <strong className="font-mono">{String(execStep?.evaluatedOutcome ?? result.decision)}</strong>{" "}
            through guardrails, LLM diagnosis, and CCEP scoring, and safely held back mutations on external public repositories/issue trackers.
          </p>
        </div>
      )}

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
            Enable <span className="font-mono font-semibold">Execute Live Actions (bypass Shadow Dry-Run)</span> before running, or set <span className="font-mono font-semibold">EXECUTION_MODE=auto</span> on the server.
          </p>
        </div>
      )}

      {(execStep?.action === "INCIDENT_SUMMARY_ONLY" || execStep?.action === "MCP_TARGET_TICKET_HELD_NO_RUNBOOK") && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-950 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle size={14} className="text-amber-700 shrink-0" />
            <span>Posted text is not a resolution</span>
          </div>
          <p className="text-amber-900 leading-relaxed">
            CCEP scored this as safe enough to auto-act, but no mutating runbook ran (Slack/Jira text does not
            repair an API, DNS, or checkout outage). The item is held. Use Customer Site live faults for verified
            MCP repairs, or VPN/DNS tickets for host DNS flush.
          </p>
        </div>
      )}

      {execStep?.action === "KB_SUGGESTION_ONLY" && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-950 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle size={14} className="text-amber-700 shrink-0" />
            <span>No mutating runbook — this is not a resolution</span>
          </div>
          <p className="text-amber-900 leading-relaxed">
            CCEP scored the ticket as safe enough to auto-act, but NexAgent has no host/API action wired for this
            category (a Jira comment is not a fix). A suggested reply was posted and the ticket is held for a human.
            VPN/DNS tickets and ShopPulse live-target faults do run verified mutations.
          </p>
        </div>
      )}

      <ActionTakenBanner
        decision={result.decision}
        stepResults={result.stepResults}
        problem={issueContext?.heading}
      />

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
              : execStep?.action === "KB_SUGGESTION_ONLY" ||
                  execStep?.action === "INCIDENT_SUMMARY_ONLY" ||
                  execStep?.action === "MCP_TARGET_TICKET_HELD_NO_RUNBOOK"
                ? "HELD — COMMENT IS NOT A FIX"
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

          {/* CMDB Dependency & Blast-Radius Assessment */}
          {cmdbImpact && (() => {
            const matchedNode = asRecord(cmdbImpact.matchedNode);
            const downstream = Array.isArray(cmdbImpact.downstreamServices)
              ? cmdbImpact.downstreamServices.map(String)
              : [];
            const tier = String(cmdbImpact.tier ?? "EDGE");
            const blastScore = Number(cmdbImpact.blastRadiusScore ?? 0);
            const safeAuto = cmdbImpact.safeForAutoRemediation !== false;
            return (
              <div className={`rounded-md border p-2.5 text-[11px] space-y-1.5 ${safeAuto ? "bg-slate-50 border-slate-200" : "bg-amber-50/70 border-amber-200"}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">
                    CMDB Service: {String(matchedNode?.name ?? "Isolated Endpoint / Edge")}
                  </span>
                  <div className="flex items-center gap-1.5 font-mono">
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                      tier === "CRITICAL_CORE" || tier === "HIGH_DEPENDENCY"
                        ? "bg-rose-50 border-rose-200 text-rose-800"
                        : "bg-emerald-50 border-emerald-200 text-emerald-800"
                    }`}>
                      {tier}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700 tabular-nums">
                      Blast {(blastScore * 100).toFixed(0)}%
                    </span>
                  </div>
                </div>
                {typeof cmdbImpact.reason === "string" && (
                  <p className="text-slate-700 leading-snug">{cmdbImpact.reason}</p>
                )}
                {downstream.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    <span className="text-slate-500 font-mono">Downstream:</span>
                    {downstream.map((svc) => (
                      <span key={svc} className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px] text-slate-800">
                        {svc}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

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
            {typeof execStep?.playbook === "string" && (
              <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-800">
                {execStep.playbook}
              </span>
            )}
            {typeof execStep?.action === "string" && (
              <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-800">
                {execStep.action}
              </span>
            )}
          </div>

          {jiraTransition && (
            <div className={`text-[11px] font-mono px-2.5 py-1.5 rounded border ${
              jiraTransition.success
                ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                : "bg-slate-50 border-slate-200 text-slate-700"
            }`}>
              Jira Transition ({String(jiraTransition.mode ?? "mock")}):{" "}
              {jiraTransition.success
                ? `${String(jiraTransition.issueKey)} -> ${String(jiraTransition.transitionedTo)}`
                : `Skipped/Failed (${String(jiraTransition.error ?? "unknown")})`}
            </div>
          )}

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
            const verified = Boolean(tele.verificationPassed ?? (tele.executed && (tele.dnsFlushed || tele.gatewayPing)));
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
                    <p className="text-[10px] text-slate-500 uppercase font-mono">Health / Cache</p>
                    <p className={`font-semibold ${verified ? "text-emerald-700" : "text-red-700"}`}>
                      {tele.dnsFlushed ? "DNS Flushed & Refreshed" : verified ? "Checks Passed" : "Skipped / Failed"}
                    </p>
                  </div>
                  <div className="bg-white p-1.5 rounded border border-slate-200">
                    <p className="text-[10px] text-slate-500 uppercase font-mono">Connectivity / Probe</p>
                    <p className={`font-semibold ${tele.gatewayPing ? "text-emerald-700" : "text-red-700"}`}>
                      {tele.gatewayPing ? "Reachable / Valid" : "Unreachable"}
                    </p>
                  </div>
                  <div className="bg-white p-1.5 rounded border border-slate-200">
                    <p className="text-[10px] text-slate-500 uppercase font-mono">Gate</p>
                    <p className={`font-semibold ${verified ? "text-emerald-700" : "text-red-700"}`}>
                      {verified ? "Passed" : "Escalated"}
                    </p>
                  </div>
                </div>
                {Array.isArray(tele.actionsTaken) && tele.actionsTaken.length > 0 && (
                  <ul className="space-y-0.5 text-[11px] text-slate-800 bg-white/80 p-2 rounded border border-slate-200 list-disc pl-5">
                    {tele.actionsTaken.map((act, idx) => (
                      <li key={idx}>{act}</li>
                    ))}
                  </ul>
                )}
                <p className="text-[11px] font-mono text-slate-800 bg-white/80 p-2 rounded border border-slate-200 break-words">
                  {tele.summary}
                </p>
                {Array.isArray(tele.commandLogs) && tele.commandLogs.length > 0 && (
                  <pre className="text-[11px] font-mono text-slate-700 bg-white p-2 rounded border border-slate-200 whitespace-pre-wrap break-words max-h-36 overflow-y-auto">
                    {tele.commandLogs.join("\n")}
                  </pre>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {/* KB Self-Learning outcome */}
      {(kbQualityStep || kbIngestStep) && (
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
            <BookOpen size={13} className="text-blue-600 shrink-0" />
            <span>Knowledge Base Ingestion Gate</span>
          </div>
          {kbQualityStep && (
            <div className={`text-xs rounded px-2.5 py-1.5 border ${kbQualityStep.passed ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-amber-50 border-amber-200 text-amber-900"}`}>
              Quality Gate: {kbQualityStep.passed ? "PASSED" : "BLOCKED"} — {String(kbQualityStep.reason ?? "")}
            </div>
          )}
          {kbIngestStep && (
            <div className={`text-xs rounded px-2.5 py-1.5 border ${kbIngestStep.ingested ? "bg-blue-50 border-blue-200 text-blue-900" : "bg-slate-50 border-slate-200 text-slate-700"}`}>
              {kbIngestStep.ingested
                ? `Ingested into KB vector store (${String(kbIngestStep.kbId ?? "OK")})`
                : `Not ingested (${String(kbIngestStep.reason ?? "skipped")})`}
            </div>
          )}
        </div>
      )}

      {/* Interactive Requester / Operator Fix Confirmation Feedback Loop */}
      {result.decisionId &&
        result.decision === "AUTO_RESOLVE" &&
        !isShadowEvaluated &&
        !isLivePublicDryRun && (() => {
          const confirmed = localConfirm ?? (result.humanConfirmed
            ? { resolved: result.humanConfirmed.resolved, note: result.humanConfirmed.note ?? "" }
            : null);

          const submitConfirm = async (resolved: boolean) => {
            if (!result.decisionId) return;
            setConfirmBusy(true);
            setConfirmErr("");
            try {
              const res = await api.decisions.confirm(result.decisionId, resolved);
              setLocalConfirm({ resolved: res.resolved, note: res.note });
              onConfirmed?.();
            } catch (e) {
              setConfirmErr(e instanceof Error ? e.message : String(e));
            } finally {
              setConfirmBusy(false);
            }
          };

          return (
            <div className={`rounded-lg border p-3 space-y-2 text-xs ${
              confirmed
                ? confirmed.resolved
                  ? "bg-emerald-50/70 border-emerald-200"
                  : "bg-amber-50 border-amber-300"
                : "bg-blue-50/60 border-blue-200"
            }`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">
                  {confirmed
                    ? confirmed.resolved
                      ? "Resolution Verified by User / Operator"
                      : "Reported Unresolved — Reopened & Category Penalized"
                    : "Did this fix the issue?"}
                </span>
                {confirmed && (
                  <span className={`font-mono text-[10px] font-semibold px-2 py-0.5 rounded border ${
                    confirmed.resolved
                      ? "bg-white border-emerald-300 text-emerald-800"
                      : "bg-white border-amber-300 text-amber-800"
                  }`}>
                    {confirmed.resolved ? "CONFIRMED_FIXED" : "OVERRIDE_TO_ESCALATE"}
                  </span>
                )}
              </div>
              {confirmed ? (
                <p className="text-[11px] text-slate-700 leading-relaxed">{confirmed.note}</p>
              ) : (
                <div className="flex flex-wrap gap-2 items-center">
                  <button
                    type="button"
                    disabled={confirmBusy}
                    onClick={() => submitConfirm(true)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <CheckCircle2 size={13} />
                    Yes — Mark Verified
                  </button>
                  <button
                    type="button"
                    disabled={confirmBusy}
                    onClick={() => submitConfirm(false)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <XCircle size={13} />
                    No — Still Broken, Reopen &amp; Penalize Category
                  </button>
                </div>
              )}
              {confirmErr && <p className="text-[11px] text-rose-700">{confirmErr}</p>}
            </div>
          );
        })()}

      {/* Contextual Workflow Next Actions */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {isEscalated && (
              <Link
                href="/approvals"
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition-colors"
              >
                Review in Approvals
                <ArrowRight size={12} />
              </Link>
            )}
            {canPromoteToKb && (
              <button
                type="button"
                onClick={handleSaveToKb}
                disabled={kbSaveState === "saving" || kbSaveState === "saved"}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <Sparkles size={12} />
                {kbSaveState === "saving"
                  ? "Queuing KB…"
                  : kbSaveState === "saved"
                    ? "Queued for KB"
                    : "Save Resolution to KB"}
              </button>
            )}
            {result.pipelineType !== "KB_SELF_LEARNING" && (
              <Link
                href="/ccep"
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-medium transition-colors"
              >
                CCEP Explainability
                <ArrowRight size={12} />
              </Link>
            )}
            {result.pipelineType === "KB_SELF_LEARNING" && (
              <Link
                href="/knowledge-base"
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-medium transition-colors"
              >
                View Knowledge Base
                <ArrowRight size={12} />
              </Link>
            )}
          </div>
          <button
            type="button"
            onClick={handleCopySummary}
            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-600 text-[11px] font-medium transition-colors cursor-pointer"
          >
            <Copy size={12} />
            {copied ? "Copied" : "Copy Summary"}
          </button>
        </div>
        {kbSaveMsg && (
          <div className={`text-[11px] flex items-center justify-between gap-2 px-2 py-1 rounded ${kbSaveState === "error" ? "bg-rose-50 text-rose-700" : "bg-blue-50 text-blue-800"}`}>
            <span>{kbSaveMsg}</span>
            {kbSaveState === "saved" && (
              <Link href="/knowledge-base" className="font-semibold underline shrink-0">
                Open KB →
              </Link>
            )}
          </div>
        )}

        {handoffLinks.length > 0 && (
          <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
            <div className="flex items-center gap-1 text-[10px] font-mono font-semibold uppercase tracking-wider text-slate-500">
              <GitBranch size={11} className="text-blue-600" />
              <span>Connected Workflow Handoffs</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {handoffLinks.map((hl) => (
                <Link
                  key={hl.href + hl.label}
                  href={hl.href}
                  className={
                    hl.tone === "primary"
                      ? "inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-medium transition-colors"
                      : "inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-medium transition-colors"
                  }
                >
                  {hl.label}
                  <ArrowRight size={11} />
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="flex justify-between items-center text-[11px] text-slate-500 pt-1 border-t border-slate-200">
        <span>Run ID</span>
        <span className="font-mono">{result.runId}</span>
      </div>
    </div>
  );
}
