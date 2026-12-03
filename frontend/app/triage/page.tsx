"use client";

import { useRef, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatefulButton } from "@/components/ui/stateful-button";
import { Input } from "@/components/ui/input";
import { usePipeline } from "@/lib/usePipeline";
import { Play, Square, Clock, Zap, Terminal, Radio, CheckCircle2, Activity } from "lucide-react";

const STATUS_CONFIG: Record<string, { color: string; dotColor: string }> = {
  STARTED:   { color: "text-blue-500",    dotColor: "bg-blue-500" },
  COMPLETED: { color: "text-emerald-600", dotColor: "bg-emerald-500" },
  RETRYING:  { color: "text-amber-600",   dotColor: "bg-amber-400" },
  FAILED:    { color: "text-red-600",     dotColor: "bg-red-500" },
};

const PRESETS = [
  { key: "JIRA-101", t: "VPN Connection & DNS Cache Failure (Real Host Auto-Fix)", d: "User cannot connect to corporate VPN. Remote Access service (RasMan) and DNS cache degraded on local laptop." },
  { key: "JIRA-102", t: "Double Charged Billing Dispute", d: "Customer billed twice for invoice #INV-9921. Urgent refund required." },
  { key: "JIRA-103", t: "SSL Certificate Expiry — api.company.com", d: "SSL cert expires in 3 days. Auto-renewal failed." },
  { key: "JIRA-104", t: "Database High Latency & Drop Warning", d: "Production DB latency spiked above 500ms, us-east-1." },
];

const JIRA_LIVE_ISSUES = [
  { key: "SCRUM-5", t: "VPN Connection & DNS Cache Failure", d: "User cannot connect to corporate VPN. Remote Access service (RasMan) and DNS cache degraded on local laptop." },
  { key: "SCRUM-1", t: "Task 1", d: "Initial onboarding setup and dev environment configuration." },
  { key: "SCRUM-2", t: "Task 2", d: "Core API authentication and session token verification." },
];

const IT_TEMPLATES = [
  {
    name: "VPN & DNS (Host Auto-Fix)",
    key: "SCRUM-5",
    t: "VPN Connection & DNS Cache Failure",
    d: "User cannot connect to corporate VPN. Remote Access service (RasMan) and DNS cache degraded on local laptop.",
  },
  {
    name: "Double Charge (Finance Risk)",
    key: "JIRA-BILL-99",
    t: "Double Charged Billing Dispute #INV-8891",
    d: "Customer was charged $1,200 twice for invoice #INV-8891. Requesting immediate credit card reversal.",
  },
  {
    name: "AD Account Lockout",
    key: "JIRA-AUTH-42",
    t: "Active Directory Account Locked Out",
    d: "User user@nexagent.ai exceeded 5 invalid login attempts on Okta SSO. Unlock account and issue temporary PIN.",
  },
  {
    name: "Staging Spooler Load",
    key: "JIRA-DEV-12",
    t: "Print Spooler high CPU on staging print-server",
    d: "Non-critical CPU spike on dev spooler worker pool. Staging environment only, zero customer impact.",
  },
];

export default function TriagePage() {
  const [isLiveJira, setIsLiveJira] = useState(false);
  const [issueKey, setIssueKey] = useState("SCRUM-5");
  const [title, setTitle] = useState(PRESETS[0].t);
  const [description, setDescription] = useState(PRESETS[0].d);

  const { run, stop, streaming, steps, rawLog, result, error } = usePipeline();
  const terminalBodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (terminalBodyRef.current) {
      terminalBodyRef.current.scrollTop = terminalBodyRef.current.scrollHeight;
    }
  }, [rawLog]);

  return (
    <AppShell>
      <div className="space-y-6 w-full">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Zap size={15} className="text-primary" />Ticket Triage Pipeline
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-xs text-muted-foreground">
              ITIL-classified triage: fetch → classify → KB search → dual-LLM → guardrails → CCEP → auto-resolve or escalate
            </p>

            {/* Mode Selector */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                disabled={streaming}
                onClick={() => {
                  setIsLiveJira(false);
                  setIssueKey(PRESETS[0].key);
                  setTitle(PRESETS[0].t);
                  setDescription(PRESETS[0].d);
                }}
                className={`inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  !isLiveJira
                    ? "bg-slate-900 text-white border-slate-900"
                    : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                }`}
              >
                Demo Scenarios
              </button>
              <button
                type="button"
                disabled={streaming}
                onClick={() => {
                  setIsLiveJira(true);
                  setIssueKey("SCRUM-5");
                  setTitle(JIRA_LIVE_ISSUES[0].t);
                  setDescription(JIRA_LIVE_ISSUES[0].d);
                }}
                className={`inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  isLiveJira
                    ? "bg-blue-600 text-white border-blue-600"
                    : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                }`}
              >
                <Radio size={13} />
                Live Jira Cloud Issue / Custom Input
              </button>
            </div>

            {!isLiveJira ? (
              /* Quick scenario presets */
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2.5">
                {PRESETS.map((s) => (
                  <button
                    key={s.t}
                    type="button"
                    onClick={() => {
                      setIssueKey(s.key);
                      setTitle(s.t);
                      setDescription(s.d);
                    }}
                    disabled={streaming}
                    className={`rounded-lg p-3 text-left group disabled:opacity-50 disabled:pointer-events-none border transition-colors cursor-pointer ${
                      title === s.t
                        ? "border-blue-600 bg-blue-50/70"
                        : "bg-white border-slate-200 hover:bg-slate-50 hover:border-slate-300"
                    }`}
                  >
                    <span className="text-[11px] font-mono font-semibold text-blue-700 uppercase tracking-wider">{s.key}</span>
                    <p className="text-xs font-medium text-slate-900 mt-1 line-clamp-2 leading-snug">{s.t}</p>
                  </button>
                ))}
              </div>
            ) : (
              /* Live Jira & Real Input Box */
              <div className="space-y-2 p-3 rounded-xl border border-blue-500/30 bg-blue-500/5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400">
                    <Terminal size={12} />
                    <span>Real Jira Cloud Tickets & Templates:</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <CheckCircle2 size={12} className="text-emerald-500" />
                    <span>Jira Cloud & Slack #it-support ready</span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {JIRA_LIVE_ISSUES.map((issue) => (
                    <button
                      key={issue.key}
                      type="button"
                      disabled={streaming}
                      onClick={() => {
                        setIssueKey(issue.key);
                        setTitle(issue.t);
                        setDescription(issue.d);
                      }}
                      className={`text-[11px] px-2.5 py-1 rounded-md border transition-colors ${
                        issueKey === issue.key
                          ? "bg-blue-600 text-white border-blue-600 font-semibold"
                          : "bg-background/80 border-blue-500/30 hover:bg-blue-500/10 text-foreground"
                      }`}
                    >
                      {issue.key} — {issue.t}
                    </button>
                  ))}
                  {IT_TEMPLATES.slice(1).map((tmpl) => (
                    <button
                      key={tmpl.name}
                      type="button"
                      disabled={streaming}
                      onClick={() => {
                        setIssueKey(tmpl.key);
                        setTitle(tmpl.t);
                        setDescription(tmpl.d);
                      }}
                      className="text-[11px] px-2.5 py-1 rounded-md bg-background/80 border border-blue-500/30 hover:bg-blue-500/10 text-foreground transition-colors"
                    >
                      {tmpl.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">Ticket / Issue Key</label>
                <Input
                  value={issueKey}
                  onChange={(e) => setIssueKey(e.target.value)}
                  disabled={streaming}
                  placeholder="e.g. SCRUM-5"
                />
              </div>
              <div className="space-y-1.5 md:col-span-3">
                <label className="text-xs font-medium text-muted-foreground">Ticket Title</label>
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  disabled={streaming}
                  placeholder="e.g. VPN Access Password Reset Request"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Description</label>
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={streaming}
                placeholder="User problem details, diagnostic output..."
              />
            </div>

            {error && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-xl px-3 py-2 animate-fade-in">{error}</div>}
            <div className="flex gap-2 items-center">
              <StatefulButton
                size="sm"
                loading={streaming}
                succeeded={Boolean(result && !error && !streaming)}
                loadingLabel="Running…"
                onClick={() =>
                  run({
                    pipelineType: "TICKET_TRIAGE",
                    externalTicketId: issueKey,
                    ticketTitle: title,
                    ticketDescription: description,
                    actionType: "jira_comment",
                  })
                }
              >
                <Play size={13} className="mr-1.5" />Run Pipeline
              </StatefulButton>
              {streaming && (
                <Button size="sm" variant="outline" onClick={stop}>
                  <Square size={13} className="mr-1.5" />Stop
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Live steps */}
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2"><Clock size={14} className="text-primary" />Live Step Execution</CardTitle></CardHeader>
            <CardContent>
              {steps.length === 0 ? (
                <div className="text-center py-8 space-y-2">
                  <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center mx-auto">
                    <Clock size={16} className="text-primary/40" />
                  </div>
                  <p className="text-sm text-muted-foreground">Run pipeline to see live steps…</p>
                </div>
              ) : (
                <div className="space-y-0.5">
                  {steps.map((s) => {
                    const cfg = STATUS_CONFIG[s.status] ?? { color: "text-foreground", dotColor: "bg-slate-400" };
                    return (
                      <div key={s.stepName} className="flex items-center justify-between py-2 border-b border-border/20 last:border-0 step-connector hover:bg-accent/20 rounded-lg transition-colors duration-200 px-2">
                        <div className="flex items-center gap-2.5">
                          <div className={`w-2 h-2 rounded-full ${cfg.dotColor} ${s.status === "STARTED" ? "animate-pulse" : ""}`} />
                          <div>
                            <p className="text-sm font-mono font-medium text-foreground">{s.stepName}</p>
                            <p className="text-[11px] text-muted-foreground">{new Date(s.timestamp).toLocaleTimeString()}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {s.latencyMs !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{s.latencyMs}ms</span>}
                          <span className={`text-xs font-semibold ${cfg.color}`}>{s.status}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Result */}
          <Card>
            <CardHeader><CardTitle>Pipeline Result</CardTitle></CardHeader>
            <CardContent>
              {result ? (
                <div className="space-y-3 animate-fade-in">
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-muted-foreground">Decision</span>
                    <Badge
                      variant={
                        result.decision === "AUTO_RESOLVE"
                          ? "success"
                          : result.decision === "AUTO_RESOLVE_FAILED_VERIFICATION"
                            ? "destructive"
                            : "warning"
                      }
                    >
                      {result.decision === "AUTO_RESOLVE"
                        ? "AUTO-RESOLVED"
                        : result.decision === "AUTO_RESOLVE_FAILED_VERIFICATION"
                          ? "VERIFICATION FAILED — ESCALATED"
                          : "ESCALATE TO HUMAN"}
                    </Badge>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-muted-foreground">CCEP Score</span>
                    <span className="font-bold tabular-nums text-lg">{result.ccepScore.toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-muted-foreground">LLM Source</span>
                    {result.isMockLLM !== false ? (
                      <span className="text-[10px] uppercase font-mono font-bold tracking-wider text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-full flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                        MOCK FIXTURE
                      </span>
                    ) : (
                      <span className="text-[10px] uppercase font-mono font-bold tracking-wider text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-full flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        LIVE GEMINI
                      </span>
                    )}
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-muted-foreground">Ticket / Run ID</span>
                    <span className="text-xs font-mono text-muted-foreground">{result.runId.slice(0, 18)}…</span>
                  </div>
                  {/* CCEP score bar */}
                  {(() => {
                    const activeThreshold = result.threshold ?? 0.32;
                    return (
                      <div className="space-y-1.5 pt-1">
                        <div className="flex justify-between text-xs text-muted-foreground">
                          <span>Score</span><span>Threshold {activeThreshold.toFixed(2)}</span>
                        </div>
                        <div className="h-2.5 bg-secondary rounded-full overflow-hidden relative">
                          <div className={`h-full rounded-full score-bar-fill ${result.decision === "ESCALATE" ? "bg-amber-500" : "bg-emerald-600"}`}
                            style={{ width: `${Math.min(result.ccepScore * 100, 100)}%` }} />
                          <div className="absolute top-0 bottom-0 w-0.5 bg-primary/50" style={{ left: `${Math.min(activeThreshold * 100, 100)}%` }} />
                        </div>
                      </div>
                    );
                  })()}

                  {/* Host Remediation Telemetry (green only when verification passes; amber/red on failure) */}
                  {result.liveHostTelemetry && (() => {
                    const tele = result.liveHostTelemetry;
                    const verified = Boolean(tele.executed && tele.dnsFlushed && tele.gatewayPing);
                    const boxBorder = verified
                      ? "bg-emerald-500/10 border-emerald-500/20"
                      : "bg-rose-500/10 border-rose-500/30";
                    const headText = verified ? "text-emerald-600" : "text-rose-600";
                    const dotColor = verified ? "bg-emerald-500 animate-pulse" : "bg-rose-500";
                    return (
                      <div className={`mt-3 p-3 border rounded-2xl space-y-2 animate-scale-in ${boxBorder}`}>
                        <div className="flex items-center justify-between">
                          <span className={`text-[11px] font-semibold flex items-center gap-1.5 ${headText}`}>
                            <span className={`w-2 h-2 rounded-full ${dotColor}`} />
                            {verified
                              ? `Host Remediation Verified (${tele.platform})`
                              : `Host Remediation Failed Verification (${tele.platform})`}
                          </span>
                          <span className="text-[10px] font-mono text-slate-700 bg-background/80 px-2 py-0.5 rounded-full border border-border/40">
                            {tele.durationMs}ms
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-1.5 text-xs">
                          <div className="bg-background/80 p-1.5 rounded-xl border border-border/30">
                            <p className="text-[9px] text-muted-foreground uppercase font-mono">Service Status</p>
                            <p className={`font-semibold text-xs ${verified ? "text-emerald-600" : "text-amber-600"}`}>
                              {tele.serviceStatus || "unknown"}
                            </p>
                          </div>
                          <div className="bg-background/80 p-1.5 rounded-xl border border-border/30">
                            <p className="text-[9px] text-muted-foreground uppercase font-mono">DNS Cache</p>
                            <p className={`font-semibold text-xs ${tele.dnsFlushed ? "text-emerald-600" : "text-rose-600"}`}>
                              {tele.dnsFlushed ? "Flushed & Refreshed" : "Flush Failed / Skipped"}
                            </p>
                          </div>
                          <div className="bg-background/80 p-1.5 rounded-xl border border-border/30">
                            <p className="text-[9px] text-muted-foreground uppercase font-mono">Gateway Reachability</p>
                            <p className={`font-semibold text-xs ${tele.gatewayPing ? "text-emerald-600" : "text-rose-600"}`}>
                              {tele.gatewayPing ? "Reachable" : "Unreachable"}
                            </p>
                          </div>
                          <div className="bg-background/80 p-1.5 rounded-xl border border-border/30">
                            <p className="text-[9px] text-muted-foreground uppercase font-mono">Verification Gate</p>
                            <p className={`font-semibold text-xs ${verified ? "text-emerald-600" : "text-rose-600"}`}>
                              {verified ? "Passed" : "Escalated"}
                            </p>
                          </div>
                        </div>

                        <p className={`text-[10px] font-mono p-2 rounded-lg leading-relaxed ${verified ? "text-emerald-800/90 dark:text-emerald-300/90 bg-emerald-500/10" : "text-rose-800/90 dark:text-rose-300/90 bg-rose-500/10"}`}>
                          {tele.summary}
                        </p>
                      </div>
                    );
                  })()}
                </div>
              ) : streaming ? (
                <div className="space-y-2">
                  {[...Array(3)].map((_, i) => (
                    <div key={i} className="h-5 rounded shimmer" style={{ width: `${70 + i * 10}%` }} />
                  ))}
                </div>
              ) : (
                <div className="text-center py-8 space-y-2">
                  <div className="size-9 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto">
                    <Activity size={16} className="text-slate-600" />
                  </div>
                  <p className="text-sm text-slate-600">No result yet…</p>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* SSE log — clean light console */}
        <Card className="overflow-hidden">
          <CardHeader><CardTitle className="flex items-center gap-2"><Terminal size={14} className="text-slate-700" />Live SSE Event Stream</CardTitle></CardHeader>
          <CardContent className="p-0">
            <div className="terminal mx-4 mb-4">
              <div className="terminal-header">
                <div className="terminal-dot bg-rose-500" />
                <div className="terminal-dot bg-amber-500" />
                <div className="terminal-dot bg-emerald-500" />
                <span className="text-[11px] text-slate-600 ms-2 font-mono font-medium">ticket-triage-sse</span>
              </div>
              <div ref={terminalBodyRef} className="terminal-body h-36 overflow-y-auto space-y-0.5">
                {rawLog.length === 0 ? (
                  <p className="text-slate-600">$ awaiting pipeline execution…</p>
                ) : rawLog.map((line, i) => {
                  const cls = line.includes("COMPLETED") ? "terminal-line-completed"
                    : line.includes("FAILED") ? "terminal-line-failed"
                    : line.includes("STARTED") ? "terminal-line-started"
                    : line.includes("RETRY") ? "terminal-line-retrying"
                    : "";
                  return <div key={i} className={cls || "text-slate-800"}>
                    <span className="text-slate-500 me-2 select-none tabular-nums">{String(i + 1).padStart(2, "0")}</span>
                    {line}
                  </div>;
                })}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
