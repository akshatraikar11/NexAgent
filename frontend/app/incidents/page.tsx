"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { PipelinePageShell } from "@/components/PipelinePageShell";
import { Input } from "@/components/ui/input";
import { api, type IncidentScenario } from "@/lib/api";
import { AlertTriangle, Radio, Link2, Globe, Store } from "lucide-react";
import { LivePublicFeedPanel } from "@/components/LivePublicFeedPanel";
import { LiveTargetCustomerPanel } from "@/components/LiveTargetCustomerPanel";

const FALLBACK_PRESETS = [
  { id: "INC-8891", t: "Database Connection Timeout in Region US-East-1", d: "High severity alert: PostgreSQL connection pool exhausted. Active connections: 500/500." },
  { id: "INC-9901", t: "Payment processing service down — 100% error rate", d: "All payment API requests returning 503. Revenue impact $12k/hour." },
  { id: "INC-4401", t: "Memory Leak Detected — user-service pod", d: "K8s pod user-service-7d9f8b memory increasing from 512MB to 2.4GB. OOMKill imminent." },
  { id: "INC-7702", t: "Minor memory spike on staging worker", d: "Memory usage exceeded 80% threshold. No user impact." },
];

const TEMPLATES = [
  {
    name: "Redis OOM Outage",
    id: "SENTRY-REDIS-901",
    t: "Redis Cluster Out of Memory — Command Rejected",
    d: "OOM command not allowed when used memory > 'maxmemory'. 1,420 user session write requests failing per minute.",
    sev: "P0" as const,
    service: "redis-cluster",
    env: "production",
    errors: 1420,
  },
  {
    name: "Stripe Webhook 500",
    id: "SENTRY-PAY-404",
    t: "Stripe Webhook Signature Verification Crash",
    d: "TypeError: Cannot read properties of undefined (reading 'rawBody') at verifyStripeSignature. Dropping payment events.",
    sev: "P1" as const,
    service: "payment-webhook",
    env: "production",
    errors: 404,
  },
  {
    name: "Auth Spike",
    id: "SENTRY-AUTH-112",
    t: "Authentication Gateway Latency Surge > 4000ms",
    d: "JWT verification timeouts on auth-gateway. Cascading 504 Gateway Timeouts across all mobile app clients.",
    sev: "P1" as const,
    service: "auth-gateway",
    env: "production",
    errors: 850,
  },
  {
    name: "Worker Staging CPU",
    id: "SENTRY-STAGE-05",
    t: "Worker CPU spike on staging cluster",
    d: "Background queue worker CPU reached 85% during test fixture import. Staging only, zero customer impact.",
    sev: "P3" as const,
    service: "worker-staging",
    env: "staging",
    errors: 5,
  },
];

export default function IncidentsPage() {
  const [mode, setMode] = useState<"demo" | "live_public" | "live_target" | "custom">("demo");
  const [liveFeedItem, setLiveFeedItem] = useState<Record<string, unknown> | null>(null);
  const [liveFeedIndex, setLiveFeedIndex] = useState(0);
  const [scenarios, setScenarios] = useState<IncidentScenario[]>([]);
  const [alertId, setAlertId] = useState(FALLBACK_PRESETS[0].id);
  const [title, setTitle] = useState(FALLBACK_PRESETS[0].t);
  const [description, setDescription] = useState(FALLBACK_PRESETS[0].d);
  const [severity, setSeverity] = useState<"P0" | "P1" | "P2" | "P3">("P1");
  const [service, setService] = useState("redis-cluster");
  const [environment, setEnvironment] = useState("production");
  const [errorCount, setErrorCount] = useState(1420);

  useEffect(() => {
    api.pipelines
      .scenarios<IncidentScenario>("INCIDENT_RESPONSE")
      .then((res) => {
        if (Array.isArray(res.scenarios)) setScenarios(res.scenarios);
      })
      .catch(() => {});

    if (typeof window !== "undefined") {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get("target") === "true") {
        setMode("live_target");
      }
      const qAlert = qs.get("alertId");
      const qTitle = qs.get("title");
      const qDesc = qs.get("desc");
      const qSev = qs.get("severity") as "P0" | "P1" | "P2" | "P3" | null;
      if (qAlert || qTitle) {
        setMode("custom");
        if (qAlert) setAlertId(qAlert);
        if (qTitle) setTitle(qTitle);
        if (qDesc) setDescription(qDesc);
        if (qSev && ["P0", "P1", "P2", "P3"].includes(qSev)) setSeverity(qSev);
      }
    }
  }, []);

  function applyLiveItem(item: Record<string, unknown>, idx: number) {
    setLiveFeedItem(item);
    setLiveFeedIndex(idx);
    if (typeof item.alertId === "string") setAlertId(item.alertId);
    if (typeof item.title === "string") setTitle(item.title);
    if (typeof item.description === "string") setDescription(item.description);
    const sev = String(item.severity ?? "P2");
    if (sev === "P0" || sev === "P1" || sev === "P2" || sev === "P3") setSeverity(sev);
    if (typeof item.service === "string") setService(item.service);
    if (typeof item.environment === "string") setEnvironment(item.environment);
    if (typeof item.errorCount === "number") setErrorCount(item.errorCount);
  }

  const isCustom = mode === "custom";
  const matchedScenario = mode === "demo" ? scenarios.find((s) => s.alertId === alertId) : undefined;

  return (
    <PipelinePageShell
      title="Incident Response Pipeline"
      pipelineType="INCIDENT_RESPONSE"
      icon={<AlertTriangle size={15} />}
      description="AUTO-RESOLVED only when a mutating repair runs (ShopPulse MCP drain/rollback + health check). A Slack summary alone is held for SRE — that is not a fix."
      buildPayload={() => ({
        pipelineType: "INCIDENT_RESPONSE",
        alertId,
        ticketTitle: title,
        ticketDescription: description,
        actionType: mode !== "demo" && environment === "staging" ? "slack_notification" : "prod_deploy",
        ...(mode === "live_public" && liveFeedItem
          ? {
              metadata: {
                livePublicReadOnly: true,
                liveFeedItem: {
                  ...liveFeedItem,
                  alertId,
                  title,
                  description,
                  severity,
                  service,
                  environment,
                  errorCount,
                },
                customInput: true,
                severity,
                service,
                environment,
                errorCount,
              },
            }
          : mode === "live_target"
            ? {
                metadata: {
                  liveTarget: true,
                  customInput: true,
                  alertId,
                  severity,
                  service,
                  environment,
                  errorCount,
                },
              }
            : isCustom
            ? {
                metadata: {
                  customInput: true,
                  severity,
                  service,
                  environment,
                  errorCount,
                },
              }
            : {}),
      })}
      decisionLabel={(d) =>
        d === "AUTO_RESOLVE"
          ? "OUTAGE REPAIRED (VERIFIED ACTION)"
          : d === "AUTO_RESOLVE_FAILED_VERIFICATION"
            ? "ACTION FAILED — ESCALATED"
            : "HELD FOR SRE (NO FIX YET)"
      }
      issuePreview={
        matchedScenario ? (
          <div className="space-y-1.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                Alert {matchedScenario.alertId} — {matchedScenario.service}
              </span>
              <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                  Severity: <strong className="text-slate-900">{matchedScenario.severity}</strong>
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                  Env: <strong className="text-slate-900">{matchedScenario.environment}</strong>
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                  Errors: <strong className="text-slate-900">{matchedScenario.errorCount}</strong>
                </span>
              </div>
            </div>
            <p className="text-slate-700 break-words">{matchedScenario.description}</p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700">
            <span>
              Alert <span className="font-mono font-semibold text-slate-900">{alertId}</span> ({service} · {environment} · {severity}) queued for severity classification &amp; 90-day incident correlation.
            </span>
            <Link href="/correlation" className="inline-flex items-center gap-1 text-blue-600 hover:underline font-medium shrink-0">
              <Link2 size={12} /> Alert Correlation →
            </Link>
          </div>
        )
      }
      controls={({ disabled }) => (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setMode("demo");
                  setAlertId(FALLBACK_PRESETS[0].id);
                  setTitle(FALLBACK_PRESETS[0].t);
                  setDescription(FALLBACK_PRESETS[0].d);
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
                onClick={() => setMode("live_public")}
                className={`inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  mode === "live_public"
                    ? "bg-indigo-600 text-white border-indigo-600"
                    : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                }`}
              >
                <Globe size={13} />
                Live Public Status &amp; Postmortems
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => setMode("live_target")}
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
                  setAlertId(TEMPLATES[0].id);
                  setTitle(TEMPLATES[0].t);
                  setDescription(TEMPLATES[0].d);
                  setSeverity(TEMPLATES[0].sev);
                  setService(TEMPLATES[0].service);
                  setEnvironment(TEMPLATES[0].env);
                  setErrorCount(TEMPLATES[0].errors);
                }}
                className={`inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  mode === "custom"
                    ? "bg-amber-600 text-white border-amber-600"
                    : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                }`}
              >
                <Radio size={13} />
                Live Sentry / Custom Alert
              </button>
            </div>
            <Link href="/correlation" className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 font-medium">
              <Link2 size={13} /> View Alert Clusters
            </Link>
          </div>

          {mode === "demo" ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2.5">
              {(scenarios.length > 0
                ? scenarios.map((s) => ({ id: s.alertId, t: s.title, d: s.description, sev: s.severity }))
                : FALLBACK_PRESETS.map((p) => ({ ...p, sev: undefined }))
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setAlertId(p.id);
                    setTitle(p.t);
                    setDescription(p.d);
                  }}
                  className={`rounded-lg p-3 text-left border transition-colors cursor-pointer disabled:opacity-50 ${
                    alertId === p.id
                      ? "border-blue-600 bg-blue-50/70"
                      : "bg-white border-slate-200 hover:bg-slate-50 hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono font-semibold text-blue-700">{p.id}</span>
                    {p.sev && (
                      <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                        p.sev === "P0" || p.sev === "P1" ? "bg-rose-100 text-rose-800" : "bg-slate-100 text-slate-700"
                      }`}>
                        {p.sev}
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-medium text-slate-900 mt-1 line-clamp-2 leading-snug">{p.t}</p>
                </button>
              ))}
            </div>
          ) : mode === "live_public" ? (
            <LivePublicFeedPanel<Record<string, unknown>>
              pipelineType="INCIDENT_RESPONSE"
              selectedIndex={liveFeedIndex}
              disabled={disabled}
              renderBadge={(item) => String(item.severity ?? "P2")}
              renderTitle={(item) => String(item.title ?? "Cloud Incident")}
              renderMeta={(item) =>
                `${String(item.alertId ?? "")} · ${String(item.service ?? "service")}`
              }
              onFeedLoaded={(items) => {
                if (items.length > 0) applyLiveItem(items[0], 0);
              }}
              onSelect={applyLiveItem}
            />
          ) : mode === "live_target" ? (
            <LiveTargetCustomerPanel
              pipelineType="INCIDENT_RESPONSE"
              disabled={disabled}
              selectedRefId={alertId}
              onSelect={(sel) => {
                setAlertId(sel.refId);
                setTitle(sel.title);
                setDescription(sel.description);
                const sev = String(sel.extra?.severity ?? "P2");
                if (sev === "P0" || sev === "P1" || sev === "P2" || sev === "P3") setSeverity(sev);
                if (sel.extra?.service) setService(String(sel.extra.service));
                if (sel.extra?.environment) setEnvironment(String(sel.extra.environment));
                if (typeof sel.extra?.errorCount === "number") setErrorCount(sel.extra.errorCount);
              }}
            />
          ) : (
            <div className="space-y-2 p-3 rounded-xl border border-amber-200 bg-amber-50/70">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                <AlertTriangle size={12} />
                <span>Quick Production Templates:</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {TEMPLATES.map((tmpl) => (
                  <button
                    key={tmpl.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setAlertId(tmpl.id);
                      setTitle(tmpl.t);
                      setDescription(tmpl.d);
                      setSeverity(tmpl.sev);
                      setService(tmpl.service);
                      setEnvironment(tmpl.env);
                      setErrorCount(tmpl.errors);
                    }}
                    className={`text-[11px] px-2.5 py-1 rounded-md border transition-colors cursor-pointer ${
                      alertId === tmpl.id
                        ? "bg-amber-600 text-white border-amber-600 font-semibold"
                        : "bg-white border-amber-300 hover:bg-amber-50 text-amber-900"
                    }`}
                  >
                    {tmpl.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-6 gap-3">
            <div className="space-y-1 md:col-span-2">
              <label className="text-xs font-medium text-slate-700">Alert / Sentry ID</label>
              <Input
                value={alertId}
                onChange={(e) => setAlertId(e.target.value)}
                disabled={disabled}
                placeholder="e.g. SENTRY-1204"
              />
            </div>
            <div className="space-y-1 md:col-span-4">
              <label className="text-xs font-medium text-slate-700">Incident Title</label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={disabled}
                placeholder="e.g. Database Connection Timeout"
              />
            </div>
          </div>

          {mode !== "demo" && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Service</label>
                <Input value={service} onChange={(e) => setService(e.target.value)} disabled={disabled} />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Environment</label>
                <select
                  value={environment}
                  onChange={(e) => setEnvironment(e.target.value)}
                  disabled={disabled}
                  className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                >
                  <option value="production">production</option>
                  <option value="staging">staging</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Severity Hint</label>
                <select
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value as "P0" | "P1" | "P2" | "P3")}
                  disabled={disabled}
                  className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                >
                  <option value="P0">P0 (Critical Outage)</option>
                  <option value="P1">P1 (High Impact)</option>
                  <option value="P2">P2 (Degraded)</option>
                  <option value="P3">P3 (Minor / Staging)</option>
                </select>
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Description &amp; Error Logs</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={disabled}
              rows={2}
              placeholder="Error logs, stack trace, impact description..."
              className="w-full text-xs rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
            />
          </div>
        </div>
      )}
    />
  );
}
