"use client";

import { useEffect, useState } from "react";
import { PipelinePageShell } from "@/components/PipelinePageShell";
import { Input } from "@/components/ui/input";
import { api, type JiraScenario } from "@/lib/api";
import { Zap, Terminal, Radio, CheckCircle2 } from "lucide-react";

const FALLBACK_PRESETS = [
  { key: "JIRA-101", t: "VPN Access Password Reset Request", d: "User locked out of corporate VPN after multiple failed password attempts. Standard password reset required." },
  { key: "JIRA-102", t: "Double Charged Billing Dispute", d: "Customer billed twice for invoice #INV-9921. Urgent refund required." },
  { key: "JIRA-103", t: "Database High Latency & Drop Warning", d: "Production DB latency spiked above 500ms, us-east-1." },
  { key: "JIRA-106", t: "SSL Certificate Expiry — api.company.com", d: "SSL cert expires in 3 days. Auto-renewal failed." },
];

const JIRA_LIVE_ISSUES = [
  { key: "SCRUM-5", t: "VPN Connection & DNS Cache Failure", d: "User cannot connect to corporate VPN. Remote Access service (RasMan) and DNS cache degraded on local laptop." },
  { key: "SCRUM-1", t: "Task 1", d: "Initial onboarding setup and dev environment configuration." },
  { key: "SCRUM-2", t: "Task 2", d: "Core API authentication and session token verification." },
];

const IT_TEMPLATES = [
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
  const [scenarios, setScenarios] = useState<JiraScenario[]>([]);
  const [issueKey, setIssueKey] = useState(FALLBACK_PRESETS[0].key);
  const [title, setTitle] = useState(FALLBACK_PRESETS[0].t);
  const [description, setDescription] = useState(FALLBACK_PRESETS[0].d);

  useEffect(() => {
    api.pipelines
      .scenarios<JiraScenario>("TICKET_TRIAGE")
      .then((res) => {
        if (Array.isArray(res.scenarios) && res.scenarios.length > 0) {
          setScenarios(res.scenarios);
        }
      })
      .catch(() => {});
  }, []);

  const matchedScenario = scenarios.find((s) => s.key === issueKey);

  return (
    <PipelinePageShell
      title="Ticket Triage Pipeline"
      icon={<Zap size={15} />}
      description="ITIL-classified triage: fetch ticket → classify ITIL severity → KB search → dual-LLM diagnosis → guardrails → CCEP → auto-resolve (or host remediation) or escalate"
      decisionLabel={(d) => (d === "AUTO_RESOLVE" ? "AUTO-RESOLVED" : "ESCALATE TO HUMAN")}
      buildPayload={() => ({
        pipelineType: "TICKET_TRIAGE",
        externalTicketId: issueKey,
        ticketTitle: title,
        ticketDescription: description,
        actionType: "jira_comment",
      })}
      issuePreview={
        <div className="space-y-1.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-900">
              {isLiveJira ? `Live / Custom Input (${issueKey})` : `Ticket Context: ${issueKey}`}
            </span>
            <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
              {matchedScenario && !isLiveJira ? (
                <>
                  <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                    Category: <strong className="text-slate-900">{matchedScenario.category}</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                    Priority: <strong className="text-slate-900">{matchedScenario.priority}</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                    Reporter: <strong className="text-slate-900">{matchedScenario.reporter}</strong>
                  </span>
                </>
              ) : (
                <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-800">
                  Live Jira lookup + Dual-LLM diagnostic ready
                </span>
              )}
            </div>
          </div>
          <p className="text-slate-700 break-words leading-relaxed">{description}</p>
        </div>
      }
      controls={({ disabled }) => (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setIsLiveJira(false);
                setIssueKey(FALLBACK_PRESETS[0].key);
                setTitle(FALLBACK_PRESETS[0].t);
                setDescription(FALLBACK_PRESETS[0].d);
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
              disabled={disabled}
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
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2.5">
              {FALLBACK_PRESETS.map((s) => {
                const live = scenarios.find((sc) => sc.key === s.key);
                const cardTitle = live ? live.title : s.t;
                const cardDesc = live ? live.description : s.d;
                return (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => {
                      setIssueKey(s.key);
                      setTitle(cardTitle);
                      setDescription(cardDesc);
                    }}
                    disabled={disabled}
                    className={`rounded-lg p-3 text-left group disabled:opacity-50 disabled:pointer-events-none border transition-colors cursor-pointer ${
                      issueKey === s.key
                        ? "border-blue-600 bg-blue-50/70"
                        : "bg-white border-slate-200 hover:bg-slate-50 hover:border-slate-300"
                    }`}
                  >
                    <span className="text-[11px] font-mono font-semibold text-blue-700 uppercase tracking-wider">
                      {s.key}
                    </span>
                    <p className="text-xs font-medium text-slate-900 mt-1 line-clamp-2 leading-snug">{cardTitle}</p>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2 p-3 rounded-xl border border-blue-200 bg-blue-50/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-blue-800">
                  <Terminal size={12} />
                  <span>Real Jira Cloud Tickets & Templates:</span>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-slate-700">
                  <CheckCircle2 size={12} className="text-emerald-600" />
                  <span>Jira Cloud & Slack #it-support ready</span>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {JIRA_LIVE_ISSUES.map((issue) => (
                  <button
                    key={issue.key}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setIssueKey(issue.key);
                      setTitle(issue.t);
                      setDescription(issue.d);
                    }}
                    className={`text-[11px] px-2.5 py-1 rounded-md border transition-colors cursor-pointer ${
                      issueKey === issue.key
                        ? "bg-blue-600 text-white border-blue-600 font-semibold"
                        : "bg-white border-blue-200 hover:bg-blue-50 text-blue-900"
                    }`}
                  >
                    {issue.key} — {issue.t}
                  </button>
                ))}
                {IT_TEMPLATES.map((tmpl) => (
                  <button
                    key={tmpl.name}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setIssueKey(tmpl.key);
                      setTitle(tmpl.t);
                      setDescription(tmpl.d);
                    }}
                    className="text-[11px] px-2.5 py-1 rounded-md bg-white border border-blue-200 hover:bg-blue-50 text-blue-900 transition-colors cursor-pointer"
                  >
                    {tmpl.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-700">Ticket / Issue Key</label>
              <Input
                value={issueKey}
                onChange={(e) => setIssueKey(e.target.value)}
                disabled={disabled}
                placeholder="e.g. SCRUM-5"
              />
            </div>
            <div className="space-y-1.5 md:col-span-3">
              <label className="text-xs font-medium text-slate-700">Ticket Title</label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={disabled}
                placeholder="e.g. VPN Access Password Reset Request"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-700">Description</label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={disabled}
              placeholder="User problem details, diagnostic output..."
            />
          </div>
        </div>
      )}
    />
  );
}
