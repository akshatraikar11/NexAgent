"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { PipelinePageShell } from "@/components/PipelinePageShell";
import { Input } from "@/components/ui/input";
import { api, type JiraScenario, type AgentDevice } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { Zap, Terminal, Radio, Laptop, Globe, Store } from "lucide-react";
import { LivePublicFeedPanel } from "@/components/LivePublicFeedPanel";
import { LiveTargetCustomerPanel } from "@/components/LiveTargetCustomerPanel";

const FALLBACK_PRESETS = [
  { key: "JIRA-101", t: "VPN Access Password Reset Request", d: "User locked out of corporate VPN after multiple failed password attempts. Standard password reset required.", c: "IT_SUPPORT" },
  { key: "JIRA-102", t: "Double Charged Billing Dispute", d: "Customer billed twice for invoice #INV-9921. Urgent refund required.", c: "BILLING" },
  { key: "JIRA-103", t: "Database High Latency & Drop Warning", d: "Production DB latency spiked above 500ms, us-east-1.", c: "INFRASTRUCTURE" },
  { key: "JIRA-106", t: "SSL Certificate Expiry — api.company.com", d: "SSL cert expires in 3 days. Auto-renewal failed.", c: "INFRASTRUCTURE" },
];

const JIRA_LIVE_ISSUES = [
  { key: "SCRUM-5", t: "VPN Connection & DNS Cache Failure", d: "User cannot connect to corporate VPN. Remote Access service (RasMan) and DNS cache degraded on local laptop.", c: "IT_SUPPORT" },
  { key: "SCRUM-1", t: "Task 1", d: "Initial onboarding setup and dev environment configuration.", c: "IT_SUPPORT" },
  { key: "SCRUM-2", t: "Task 2", d: "Core API authentication and session token verification.", c: "IT_SUPPORT" },
];

const IT_TEMPLATES = [
  {
    name: "Double Charge (Finance Risk)",
    key: "JIRA-BILL-99",
    t: "Double Charged Billing Dispute #INV-8891",
    d: "Customer was charged $1,200 twice for invoice #INV-8891. Requesting immediate credit card reversal.",
    c: "BILLING",
  },
  {
    name: "AD Account Lockout",
    key: "JIRA-AUTH-42",
    t: "Active Directory Account Locked Out",
    d: "User user@nexagent.ai exceeded 5 invalid login attempts on Okta SSO. Unlock account and issue temporary PIN.",
    c: "IT_SUPPORT",
  },
  {
    name: "Staging Spooler Load",
    key: "JIRA-DEV-12",
    t: "Print Spooler high CPU on staging print-server",
    d: "Non-critical CPU spike on dev spooler worker pool. Staging environment only, zero customer impact.",
    c: "IT_SUPPORT",
  },
  {
    name: "Disk Temp Cache Cleanup",
    key: "JIRA-DISK-24",
    t: "Disk temp cache full on workstation host",
    d: "Local temp directory cache buildup triggering low storage warning. Clean stale nexagent-tmp cache files and verify disk headroom.",
    c: "IT_SUPPORT",
  },
  {
    name: "TLS Cert & Clock Verify",
    key: "JIRA-TLS-31",
    t: "Verify TLS certificate expiry on api.github.com",
    d: "Scheduled TLS certificate & system clock drift check before client integration window.",
    c: "IT_SUPPORT",
  },
];

function previewPlaybook(title: string, description: string, category: string): string | null {
  const text = `${title} ${description} ${category}`.toLowerCase();
  if (
    text.includes("vpn") ||
    text.includes("dns") ||
    text.includes("network") ||
    text.includes("connectivity") ||
    text.includes("gateway") ||
    text.includes("wifi") ||
    text.includes("wi-fi") ||
    text.includes("adapter") ||
    (text.includes("connection") && (text.includes("vpn") || text.includes("network") || text.includes("internet")))
  ) {
    return "NETWORK_DIAGNOSTIC_AND_REMEDIATION";
  }
  if (/ssl|tls|cert|certificate|https|x509|expir/.test(text)) return "TLS_CERT_AND_CLOCK_CHECK";
  if (/disk|storage|temp|cache|space|full|cleanup|quota/.test(text)) return "DISK_AND_CACHE_MAINTENANCE";
  if (/okta|sso|idp|session|enrollment|token|oauth|saml|mfa|lockout/.test(text)) {
    return "IAM_SESSION_AND_ACCESS_REPAIR";
  }
  if (/spooler|service health|service degraded|service down|service restart|worker|cpu|memory|daemon|process crash|latency|timeout/.test(text)) {
    return "SERVICE_HEALTH_AND_RESTART";
  }
  return null;
}

export default function TriagePage() {
  const { user } = useAuth();
  const [mode, setMode] = useState<"demo" | "live_public" | "live_target" | "custom">("demo");
  const [fetchFromJiraApi, setFetchFromJiraApi] = useState(false);
  const [liveFeedItem, setLiveFeedItem] = useState<Record<string, unknown> | null>(null);
  const [liveFeedIndex, setLiveFeedIndex] = useState(0);
  const [scenarios, setScenarios] = useState<JiraScenario[]>([]);
  const [devices, setDevices] = useState<AgentDevice[]>([]);
  const [issueKey, setIssueKey] = useState(FALLBACK_PRESETS[0].key);
  const [title, setTitle] = useState(FALLBACK_PRESETS[0].t);
  const [description, setDescription] = useState(FALLBACK_PRESETS[0].d);
  const [category, setCategory] = useState(FALLBACK_PRESETS[0].c);
  const [actionType, setActionType] = useState("jira_comment");
  const [deviceId, setDeviceId] = useState("");

  useEffect(() => {
    api.pipelines
      .scenarios<JiraScenario>("TICKET_TRIAGE")
      .then((res) => {
        if (Array.isArray(res.scenarios) && res.scenarios.length > 0) {
          setScenarios(res.scenarios);
        }
      })
      .catch(() => {});

    if (typeof window !== "undefined") {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get("target") === "true") {
        setMode("live_target");
      }
      const qKey = qs.get("key");
      const qTitle = qs.get("title");
      const qDesc = qs.get("desc");
      const qCat = qs.get("category");
      if (qKey || qTitle) {
        setMode("custom");
        setFetchFromJiraApi(false);
        if (qKey) setIssueKey(qKey);
        if (qTitle) setTitle(qTitle);
        if (qDesc) setDescription(qDesc);
        if (qCat) setCategory(qCat);
      }
    }

    if (user?.role === "ADMIN") {
      api.agent
        .devices()
        .then((list) => {
          if (Array.isArray(list)) {
            setDevices(list);
            if (list.length > 0) setDeviceId(list[0].id);
          }
        })
        .catch(() => {});
    }
  }, [user?.role]);

  function applyLiveItem(item: Record<string, unknown>, idx: number) {
    setLiveFeedItem(item);
    setLiveFeedIndex(idx);
    if (typeof item.key === "string") setIssueKey(item.key);
    if (typeof item.title === "string") setTitle(item.title);
    if (typeof item.description === "string") setDescription(item.description);
    if (typeof item.category === "string") setCategory(item.category);
  }

  const isLiveJira = mode === "custom";
  const matchedScenario = scenarios.find((s) => s.key === issueKey);
  const detectedPlaybook = previewPlaybook(title, description, category);
  const isVpnOrNetwork = detectedPlaybook !== null;

  return (
    <PipelinePageShell
      title="Ticket Triage Pipeline"
      pipelineType="TICKET_TRIAGE"
      icon={<Zap size={15} />}
      description="AUTO-RESOLVED only after a verified mutation (DNS/VPN, Disk/Cache, TLS/Clock, Service Health, IAM session repair, or ShopPulse MCP). A Jira/KB comment alone is held for a human."
      decisionLabel={(d) =>
        d === "AUTO_RESOLVE"
          ? "AUTO-RESOLVED (VERIFIED ACTION)"
          : d === "AUTO_RESOLVE_FAILED_VERIFICATION"
            ? "ACTION FAILED — ESCALATED"
            : "HELD FOR HUMAN (NO FIX YET)"
      }
      buildPayload={() => ({
        pipelineType: "TICKET_TRIAGE",
        externalTicketId: issueKey,
        ...(isLiveJira && fetchFromJiraApi ? {} : { ticketTitle: title, ticketDescription: description }),
        actionType,
        metadata: {
          category,
          ...(isLiveJira && fetchFromJiraApi ? { forceFetchJira: true } : {}),
          ...(mode === "live_public" && liveFeedItem
            ? {
                livePublicReadOnly: true,
                liveFeedItem: {
                  ...liveFeedItem,
                  key: issueKey,
                  title,
                  description,
                  category,
                },
              }
            : mode === "live_target"
              ? { liveTarget: true, ticketId: issueKey }
              : {}),
          ...(deviceId.trim() ? { deviceId: deviceId.trim() } : {}),
        },
      })}
      issuePreview={
        <div className="space-y-1.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-900">
              {mode === "live_public"
                ? `Live Public Feed Item (${issueKey})`
                : isLiveJira
                  ? `Live / Custom Input (${issueKey})`
                  : `Ticket Context: ${issueKey}`}
            </span>
            <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
              {matchedScenario && mode === "demo" ? (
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
                  {mode === "live_public"
                    ? "Public read-only live data"
                    : fetchFromJiraApi
                      ? "Jira Cloud live lookup"
                      : "Custom input"}{" "}
                  · {category} · {actionType}
                </span>
              )}
            </div>
          </div>
          <p className="text-slate-700 break-words leading-relaxed">
            {isLiveJira && fetchFromJiraApi
              ? `Will fetch live title & description for ${issueKey} from the configured Jira Cloud / MCP connector during step 1.`
              : description}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px] font-mono">
            <span
              className={`px-2 py-0.5 rounded border ${
                detectedPlaybook
                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                  : "bg-amber-50 border-amber-200 text-amber-800"
              }`}
            >
              Playbook: {detectedPlaybook ?? "NONE (Comment-Only Escalation)"}
            </span>
          </div>
        </div>
      }
      controls={({ disabled }) => (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setMode("demo");
                setFetchFromJiraApi(false);
                setIssueKey(FALLBACK_PRESETS[0].key);
                setTitle(FALLBACK_PRESETS[0].t);
                setDescription(FALLBACK_PRESETS[0].d);
                setCategory(FALLBACK_PRESETS[0].c);
              }}
              className={`inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border font-medium transition-colors cursor-pointer whitespace-nowrap ${
                mode === "demo"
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
                setMode("live_public");
                setFetchFromJiraApi(false);
              }}
              className={`inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border font-medium transition-colors cursor-pointer whitespace-nowrap ${
                mode === "live_public"
                  ? "bg-indigo-600 text-white border-indigo-600"
                  : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
              }`}
            >
              <Globe size={13} />
              Live Public Feed
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setMode("live_target");
                setFetchFromJiraApi(false);
              }}
              className={`inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border font-medium transition-colors cursor-pointer whitespace-nowrap ${
                mode === "live_target"
                  ? "bg-emerald-700 text-white border-emerald-700"
                  : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
              }`}
            >
              <Store size={13} />
              Live Customer App (MCP)
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setMode("custom");
                setIssueKey("SCRUM-5");
                setTitle(JIRA_LIVE_ISSUES[0].t);
                setDescription(JIRA_LIVE_ISSUES[0].d);
                setCategory(JIRA_LIVE_ISSUES[0].c);
              }}
              className={`inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border font-medium transition-colors cursor-pointer whitespace-nowrap ${
                mode === "custom"
                  ? "bg-blue-600 text-white border-blue-600"
                  : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
              }`}
            >
              <Radio size={13} />
              Live Jira Issue / Custom Input
            </button>
          </div>

          {mode === "demo" ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2.5">
              {FALLBACK_PRESETS.map((s) => {
                const live = scenarios.find((sc) => sc.key === s.key);
                const cardTitle = live ? live.title : s.t;
                const cardDesc = live ? live.description : s.d;
                const cardCat = live ? live.category : s.c;
                return (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => {
                      setIssueKey(s.key);
                      setTitle(cardTitle);
                      setDescription(cardDesc);
                      setCategory(cardCat);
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
          ) : mode === "live_public" ? (
            <LivePublicFeedPanel<Record<string, unknown>>
              pipelineType="TICKET_TRIAGE"
              selectedIndex={liveFeedIndex}
              disabled={disabled}
              renderBadge={(item) => String(item.key ?? "TICKET")}
              renderTitle={(item) => String(item.title ?? "Live Issue")}
              renderMeta={(item) =>
                `${String(item.category ?? "IT_SUPPORT")} · ${String(item.priority ?? "MEDIUM")}`
              }
              onFeedLoaded={(items) => {
                if (items.length > 0) applyLiveItem(items[0], 0);
              }}
              onSelect={applyLiveItem}
            />
          ) : mode === "live_target" ? (
            <LiveTargetCustomerPanel
              pipelineType="TICKET_TRIAGE"
              disabled={disabled}
              selectedRefId={issueKey}
              onSelect={(sel) => {
                setIssueKey(sel.refId);
                setTitle(sel.title);
                setDescription(sel.description);
                if (sel.extra?.category) setCategory(String(sel.extra.category));
                if (sel.actionType) setActionType(sel.actionType);
              }}
            />
          ) : (
            <div className="space-y-2.5 p-3 rounded-xl border border-blue-200 bg-blue-50/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-blue-800">
                  <Terminal size={12} />
                  <span>Quick Templates &amp; Jira Keys:</span>
                </div>
                <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fetchFromJiraApi}
                    onChange={(e) => setFetchFromJiraApi(e.target.checked)}
                    disabled={disabled}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  Fetch live fields from Jira API (ignore text overrides)
                </label>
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
                      setCategory(issue.c);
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
                      setCategory(tmpl.c);
                      setFetchFromJiraApi(false);
                    }}
                    className={`text-[11px] px-2.5 py-1 rounded-md border transition-colors cursor-pointer ${
                      issueKey === tmpl.key
                        ? "bg-blue-600 text-white border-blue-600 font-semibold"
                        : "bg-white border-blue-200 hover:bg-blue-50 text-blue-900"
                    }`}
                  >
                    {tmpl.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-6 gap-3">
            <div className="space-y-1.5 md:col-span-1">
              <label className="text-xs font-medium text-slate-700">Issue Key</label>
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
                disabled={disabled || (isLiveJira && fetchFromJiraApi)}
                placeholder="e.g. VPN Access Password Reset Request"
              />
            </div>
            <div className="space-y-1.5 md:col-span-1">
              <label className="text-xs font-medium text-slate-700">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                disabled={disabled}
                className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
              >
                {["IT_SUPPORT", "INFRASTRUCTURE", "BILLING", "SECURITY", "GENERAL"].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5 md:col-span-1">
              <label className="text-xs font-medium text-slate-700">Action Type</label>
              <select
                value={actionType}
                onChange={(e) => setActionType(e.target.value)}
                disabled={disabled}
                className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
              >
                <option value="jira_comment">jira_comment (0.3)</option>
                <option value="slack_notification">slack_notification (0.1)</option>
                <option value="status_change">status_change (0.5)</option>
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-700">Description</label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={disabled || (isLiveJira && fetchFromJiraApi)}
              placeholder="User problem details, diagnostic output..."
            />
          </div>

          {/* Optional Workstation Target for VPN / DNS Host Remediation */}
          {isVpnOrNetwork && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2">
                <Laptop size={15} className="text-blue-600 mt-0.5 shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-slate-900">Workstation Remediation Target (Optional)</p>
                  <p className="text-[11px] text-slate-600">
                    When <code className="font-mono">REMEDIATION_EXECUTOR=agent</code> is active, VPN/DNS tickets dispatch allowlisted repair commands to this enrolled device.{" "}
                    <Link href="/settings#workstation-agent" className="text-blue-600 hover:underline font-medium">
                      Manage devices →
                    </Link>
                  </p>
                </div>
              </div>
              <div className="sm:w-64 shrink-0">
                {devices.length > 0 ? (
                  <select
                    value={deviceId}
                    onChange={(e) => setDeviceId(e.target.value)}
                    disabled={disabled}
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                  >
                    <option value="">Default / Local Executor</option>
                    {devices.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.platform})
                      </option>
                    ))}
                  </select>
                ) : (
                  <Input
                    value={deviceId}
                    onChange={(e) => setDeviceId(e.target.value)}
                    disabled={disabled}
                    placeholder="Device UUID (if agent mode)"
                    className="h-9 text-xs"
                  />
                )}
              </div>
            </div>
          )}
        </div>
      )}
    />
  );
}
