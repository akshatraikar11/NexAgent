"use client";

import { useEffect, useState } from "react";
import { PipelinePageShell } from "@/components/PipelinePageShell";
import { Input } from "@/components/ui/input";
import { api, type IncidentScenario } from "@/lib/api";
import { AlertTriangle, Radio, ShieldAlert } from "lucide-react";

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
  },
  {
    name: "Stripe Webhook 500",
    id: "SENTRY-PAY-404",
    t: "Stripe Webhook Signature Verification Crash",
    d: "TypeError: Cannot read properties of undefined (reading 'rawBody') at verifyStripeSignature. Dropping payment events.",
  },
  {
    name: "Auth Spike",
    id: "SENTRY-AUTH-112",
    t: "Authentication Gateway Latency Surge > 4000ms",
    d: "JWT verification timeouts on auth-gateway. Cascading 504 Gateway Timeouts across all mobile app clients.",
  },
  {
    name: "Worker Staging CPU",
    id: "SENTRY-STAGE-05",
    t: "Worker CPU spike on staging cluster",
    d: "Background queue worker CPU reached 85% during test fixture import. Staging only, zero customer impact.",
  },
];

export default function IncidentsPage() {
  const [isCustom, setIsCustom] = useState(false);
  const [scenarios, setScenarios] = useState<IncidentScenario[]>([]);
  const [alertId, setAlertId] = useState(FALLBACK_PRESETS[0].id);
  const [title, setTitle] = useState(FALLBACK_PRESETS[0].t);
  const [description, setDescription] = useState(FALLBACK_PRESETS[0].d);

  useEffect(() => {
    api.pipelines
      .scenarios<IncidentScenario>("INCIDENT_RESPONSE")
      .then((res) => {
        if (Array.isArray(res.scenarios)) setScenarios(res.scenarios);
      })
      .catch(() => {});
  }, []);

  const matchedScenario = !isCustom ? scenarios.find((s) => s.alertId === alertId) : undefined;

  return (
    <PipelinePageShell
      title="Incident Response Pipeline"
      icon={<AlertTriangle size={15} />}
      description="Parse Sentry alert → classify P0–P3 severity → correlate 90-day incident history → dual-LLM Incident Commander → guardrails → CCEP → auto-summary or SRE + PagerDuty escalation"
      buildPayload={() => ({
        pipelineType: "INCIDENT_RESPONSE",
        alertId,
        ticketTitle: title,
        ticketDescription: description,
        actionType: "prod_deploy",
      })}
      decisionLabel={(d) => (d === "AUTO_RESOLVE" ? "AUTO-SUMMARY POSTED" : "ESCALATE TO SRE ON-CALL")}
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
          <p className="text-xs text-slate-700">
            Alert <span className="font-mono font-semibold">{alertId}</span> queued for P0–P3 severity classification & historical incident correlation.
          </p>
        )
      }
      controls={({ disabled }) => (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer font-medium text-slate-800">
              <input
                type="radio"
                name="incident-mode"
                checked={!isCustom}
                onChange={() => {
                  setIsCustom(false);
                  setAlertId(FALLBACK_PRESETS[0].id);
                  setTitle(FALLBACK_PRESETS[0].t);
                  setDescription(FALLBACK_PRESETS[0].d);
                }}
                disabled={disabled}
                className="text-blue-600"
              />
              Demo Scenarios
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer font-medium text-amber-800">
              <input
                type="radio"
                name="incident-mode"
                checked={isCustom}
                onChange={() => {
                  setIsCustom(true);
                  setAlertId("SENTRY-LIVE-001");
                  setTitle(TEMPLATES[0].t);
                  setDescription(TEMPLATES[0].d);
                }}
                disabled={disabled}
                className="text-blue-600"
              />
              <Radio size={12} className="animate-pulse" />
              Live Production Alert / Sentry Incident Input
            </label>
          </div>

          {!isCustom ? (
            <div className="flex flex-wrap gap-2">
              {(scenarios.length > 0
                ? scenarios.map((s) => ({ id: s.alertId, t: s.title, d: s.description }))
                : FALLBACK_PRESETS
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
                  className={`text-xs px-2.5 py-1 rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
                    alertId === p.id
                      ? "bg-blue-50 border-blue-500 text-blue-900 font-semibold"
                      : "bg-white border-slate-200 text-slate-700 hover:border-slate-300 hover:text-slate-900"
                  }`}
                >
                  {p.id}
                </button>
              ))}
            </div>
          ) : (
            <div className="space-y-2 p-2.5 rounded-lg border border-amber-200 bg-amber-50/70">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                  <AlertTriangle size={12} />
                  <span>Quick Production Templates:</span>
                </div>
                <div className="flex items-center gap-1 text-[11px] text-slate-700">
                  <ShieldAlert size={12} className="text-emerald-600" />
                  <span>Live Slack #sre-oncall dispatch ready</span>
                </div>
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
                    }}
                    className="text-[11px] px-2 py-0.5 rounded-md bg-white border border-amber-300 hover:bg-amber-50 text-amber-900 transition-colors cursor-pointer"
                  >
                    {tmpl.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Alert / Issue ID</label>
              <Input
                value={alertId}
                onChange={(e) => setAlertId(e.target.value)}
                disabled={disabled}
                placeholder="e.g. SENTRY-1204"
              />
            </div>
            <div className="space-y-1 md:col-span-2">
              <label className="text-xs font-medium text-slate-700">Incident Title</label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={disabled}
                placeholder="e.g. Database Connection Timeout"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Description & Error Logs</label>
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
