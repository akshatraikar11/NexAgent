"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatefulButton } from "@/components/ui/stateful-button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { api, type Settings, type AgentDevice, type AgentEnrollmentResult, type ConnectorsReadinessResponse, type CmdbServiceNode } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { Save, RotateCcw, Radio, CheckCircle2, Copy, Clock, Laptop, Lock, Play, ArrowRight, Server, Network } from "lucide-react";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

export default function SettingsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";

  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // CCEP Form state
  const [threshold, setThreshold] = useState("0.32");
  const [w1, setW1] = useState("0.2562");
  const [w2, setW2] = useState("0.2260");
  const [w3, setW3] = useState("0.1677");
  const [w4, setW4] = useState("0.3502");
  const [revMap, setRevMap] = useState("{}");

  // SLA Policy state
  const [slaP1, setSlaP1] = useState("1");
  const [slaP2, setSlaP2] = useState("4");
  const [slaP3, setSlaP3] = useState("8");
  const [slaP4, setSlaP4] = useState("24");
  const [savingSla, setSavingSla] = useState(false);
  const [savedSla, setSavedSla] = useState(false);

  // Workstation Agent devices & enrollment
  const [devices, setDevices] = useState<AgentDevice[]>([]);
  const [enrolling, setEnrolling] = useState(false);
  const [enrollment, setEnrollment] = useState<AgentEnrollmentResult | null>(null);

  // Webhook simulation state
  const [simulating, setSimulating] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<{ runId: string; pipeline: string; href: string } | null>(null);

  // Live Connectors & CMDB Topology state
  const [connectorState, setConnectorState] = useState<ConnectorsReadinessResponse | null>(null);
  const [cmdbNodes, setCmdbNodes] = useState<CmdbServiceNode[]>([]);
  const [cmdbBusy, setCmdbBusy] = useState(false);

  const loadAll = useCallback(() => {
    setLoading(true);
    Promise.all([
      api.settings.get(),
      api.sla.policy().catch(() => []),
      isAdmin ? api.agent.devices().catch(() => []) : Promise.resolve([]),
      api.settings.connectors().catch(() => null),
      api.settings.cmdb().catch(() => ({ nodes: [] })),
    ])
      .then(([s, policies, devs, connectorsRes, cmdbRes]) => {
        setSettings(s);
        setThreshold(String(s.ccepThreshold));
        setW1(String(s.weights.w1));
        setW2(String(s.weights.w2));
        setW3(String(s.weights.w3));
        setW4(String(s.weights.w4));
        setRevMap(JSON.stringify(s.reversibilityMap, null, 2));

        if (Array.isArray(policies)) {
          for (const p of policies) {
            if (p.priority === "P1") setSlaP1(String(p.slaHours));
            if (p.priority === "P2") setSlaP2(String(p.slaHours));
            if (p.priority === "P3") setSlaP3(String(p.slaHours));
            if (p.priority === "P4") setSlaP4(String(p.slaHours));
          }
        }
        setDevices(Array.isArray(devs) ? devs : []);
        if (connectorsRes) setConnectorState(connectorsRes);
        if (Array.isArray(cmdbRes?.nodes)) setCmdbNodes(cmdbRes.nodes);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [isAdmin]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function reset() {
    if (!settings) return;
    setThreshold(String(settings.ccepThreshold));
    setW1(String(settings.weights.w1));
    setW2(String(settings.weights.w2));
    setW3(String(settings.weights.w3));
    setW4(String(settings.weights.w4));
    setRevMap(JSON.stringify(settings.reversibilityMap, null, 2));
  }

  async function save() {
    if (!isAdmin) return;
    setError("");
    setSaving(true);
    try {
      let revMapParsed: Record<string, number>;
      try {
        revMapParsed = JSON.parse(revMap);
      } catch {
        throw new Error("Invalid JSON in Reversibility Map");
      }
      const updated = await api.settings.update({
        ccepThreshold: parseFloat(threshold),
        weights: {
          w1: parseFloat(w1),
          w2: parseFloat(w2),
          w3: parseFloat(w3),
          w4: parseFloat(w4),
        },
        reversibilityMap: revMapParsed,
      });
      setSettings(updated);
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function saveSlaPolicy() {
    if (!isAdmin) return;
    setError("");
    setSavingSla(true);
    try {
      await api.sla.updatePolicy({
        P1: parseFloat(slaP1) || 1,
        P2: parseFloat(slaP2) || 4,
        P3: parseFloat(slaP3) || 8,
        P4: parseFloat(slaP4) || 24,
      });
      setSavedSla(true);
      setTimeout(() => setSavedSla(false), 3000);
    } catch (e) {
      setError(String(e));
    } finally {
      setSavingSla(false);
    }
  }

  async function issueEnrollmentCode() {
    if (!isAdmin) return;
    setError("");
    setEnrolling(true);
    try {
      const res = await api.agent.createEnrollment(600);
      setEnrollment(res);
    } catch (e) {
      setError(String(e));
    } finally {
      setEnrolling(false);
    }
  }

  async function simulateWebhook(provider: "github" | "sentry" | "jira") {
    if (!isAdmin) return;
    setError("");
    setSimulating(provider);
    setSimResult(null);
    try {
      const body =
        provider === "github"
          ? {
              provider: "github" as const,
              event: "pull_request",
              payload: {
                action: "opened",
                pull_request: {
                  number: 42,
                  title: "Update README and add contributing guidelines",
                  body: "Simulated GitHub PR webhook from Settings",
                  head: { ref: "docs/update-readme", sha: "sha-pr-42" },
                  base: { ref: "main" },
                  user: { login: "jsmith" },
                },
              },
            }
          : provider === "sentry"
            ? {
                provider: "sentry" as const,
                payload: {
                  id: "INC-8891",
                  title: "Database High Latency & Drop Warning",
                  description: "Simulated Sentry alert webhook from Settings",
                },
              }
            : {
                provider: "jira" as const,
                payload: {
                  issue: {
                    key: "JIRA-101",
                    fields: {
                      summary: "VPN Access Password Reset Request",
                      description: "Simulated Jira issue webhook from Settings",
                    },
                  },
                },
              };

      const res = await api.webhooks.simulate(body);
      const runId = String(res.runId ?? "");
      const pipeline = String(res.pipeline ?? "");
      const route =
        pipeline === "MERGEGATE"
          ? "/mergegate"
          : pipeline === "INCIDENT_RESPONSE"
            ? "/incidents"
            : "/triage";
      if (runId) {
        setSimResult({ runId, pipeline, href: `${route}?runId=${encodeURIComponent(runId)}` });
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSimulating(null);
    }
  }

  const copyText = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const wSum = parseFloat(w1 || "0") + parseFloat(w2 || "0") + parseFloat(w3 || "0") + parseFloat(w4 || "0");
  const wSumOk = Math.abs(wSum - 1.0) < 0.005;

  return (
      <div className="space-y-6 w-full">
        {!isAdmin && (
          <div className="flex items-center gap-2.5 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
            <Lock size={15} className="text-amber-600 shrink-0" />
            <p className="text-sm text-amber-700">
              You are signed in as <strong>{user?.role}</strong>. Platform settings, SLA policies, and device enrollment are read-only for non-ADMIN users.
            </p>
          </div>
        )}

        {error && <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-600">{error}</div>}
        {saved && <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 text-sm text-emerald-700">CCEP settings saved successfully.</div>}
        {savedSla && <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 text-sm text-emerald-700">SLA policies updated successfully.</div>}

        {loading ? (
          <div className="space-y-4">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="h-40 rounded-xl shimmer" />
            ))}
          </div>
        ) : (
          <>
            {/* Inbound Webhooks Hub */}
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <CardTitle className="flex items-center gap-2">
                    <Radio size={16} className="text-primary animate-pulse" />
                    Inbound Webhook Listeners (Zero-Click Triggering)
                  </CardTitle>
                  <Badge variant="success">Dispatcher Active</Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  Connect these webhooks to trigger automated pipelines in real time, or test a simulated delivery directly below.
                </p>

                {simResult && (
                  <div className="flex items-center justify-between gap-3 p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900">
                    <span>
                      Webhook queued <strong className="font-mono">{simResult.pipeline}</strong> (Run ID: <code className="font-mono">{simResult.runId.slice(0, 12)}…</code>)
                    </span>
                    <Link href={simResult.href} className="font-semibold text-blue-700 hover:underline inline-flex items-center gap-1 shrink-0">
                      Open Run Trace <ArrowRight size={12} />
                    </Link>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
                  {[
                    {
                      key: "gh",
                      provider: "github" as const,
                      title: "GitHub Webhook",
                      desc: "Auto-triggers MergeGate on PRs & CI Triage on test failures.",
                      url: `${API_BASE}/webhooks/github`,
                    },
                    {
                      key: "sentry",
                      provider: "sentry" as const,
                      title: "Sentry Alert Webhook",
                      desc: "Auto-triggers Incident Response on production exceptions.",
                      url: `${API_BASE}/webhooks/sentry`,
                    },
                    {
                      key: "jira",
                      provider: "jira" as const,
                      title: "Jira Cloud Webhook",
                      desc: "Auto-triggers Ticket Triage & Host remediation on new issues.",
                      url: `${API_BASE}/webhooks/jira`,
                    },
                  ].map((wh) => (
                    <div key={wh.key} className="p-3 bg-secondary/40 border border-border/50 rounded-xl space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold">{wh.title}</span>
                        <span className="text-[10px] text-emerald-700 bg-emerald-500/10 px-2 py-0.5 rounded-full font-mono">
                          Listener Ready
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground">{wh.desc}</p>
                      <div className="flex items-center gap-1.5 pt-1">
                        <code className="text-[10px] bg-background/80 px-2 py-1 rounded border border-border flex-1 font-mono truncate">
                          {wh.url}
                        </code>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 w-7 p-0"
                          onClick={() => copyText(wh.url, wh.key)}
                          title="Copy webhook URL"
                        >
                          {copiedKey === wh.key ? <CheckCircle2 size={13} className="text-emerald-500" /> : <Copy size={13} />}
                        </Button>
                      </div>
                      {isAdmin && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="w-full h-7 text-[11px]"
                          disabled={simulating === wh.provider}
                          onClick={() => simulateWebhook(wh.provider)}
                        >
                          <Play size={11} className="mr-1" />
                          {simulating === wh.provider ? "Sending…" : "Simulate Delivery"}
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            {/* Threshold & Guardrails */}
            <Card>
              <CardHeader><CardTitle>CCEP Global Escalation Threshold</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <p className="text-xs text-muted-foreground">
                  Actions with CCEP score below this threshold are executed automatically. Higher scores escalate to human operators.
                </p>
                <div className="flex items-center gap-4">
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    max="1"
                    value={threshold}
                    onChange={(e) => setThreshold(e.target.value)}
                    disabled={!isAdmin}
                    className="w-32"
                  />
                  <div className="flex-1 space-y-1">
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <span>0.00 (Strict Human Sign-off)</span>
                      <span>Current: {parseFloat(threshold || "0").toFixed(2)}</span>
                      <span>1.00 (Fully Autonomous)</span>
                    </div>
                    <div className="h-2 bg-secondary rounded-full overflow-hidden">
                      <div className="h-full bg-primary rounded-full transition-all" style={{ width: `${parseFloat(threshold || "0") * 100}%` }} />
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Weights */}
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle>CCEP Weights (w1–w4)</CardTitle>
                  <Badge variant={wSumOk ? "success" : "destructive"}>Sum: {wSum.toFixed(4)}</Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-xs text-muted-foreground">
                  Formula: score = w1×(1−conf) + w2×err + w3×min(flags,3)/3 + w4×rev. Weights must sum to 1.0.
                </p>
                {[
                  { label: "w1 — Model Confidence (1−conf)", value: w1, set: setW1 },
                  { label: "w2 — Historical Error Rate", value: w2, set: setW2 },
                  { label: "w3 — Guardrail Flag Count", value: w3, set: setW3 },
                  { label: "w4 — Action Reversibility", value: w4, set: setW4 },
                ].map(({ label, value, set }) => (
                  <div key={label} className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs text-muted-foreground">{label}</label>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        max="1"
                        value={value}
                        onChange={(e) => set(e.target.value)}
                        disabled={!isAdmin}
                        className="w-24 h-7 text-xs"
                      />
                    </div>
                    <div className="h-1.5 bg-secondary rounded-full overflow-hidden">
                      <div className="h-full bg-primary rounded-full transition-all" style={{ width: `${parseFloat(value || "0") * 100}%` }} />
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Reversibility Map */}
            <Card>
              <CardHeader><CardTitle>Action Reversibility Map</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                <p className="text-xs text-muted-foreground">JSON map of action_type → reversibility weight (0.0–1.0).</p>
                <textarea
                  className="w-full h-36 bg-secondary/50 border border-border rounded-md p-3 text-xs font-mono resize-y focus:outline-none focus:ring-1 focus:ring-ring"
                  value={revMap}
                  onChange={(e) => setRevMap(e.target.value)}
                  disabled={!isAdmin}
                />
              </CardContent>
            </Card>

            <div className="flex gap-2 items-center">
              <StatefulButton
                loading={saving}
                succeeded={saved}
                loadingLabel="Saving…"
                disabled={!isAdmin || !wSumOk}
                onClick={save}
              >
                <Save size={14} className="mr-1.5" />
                Save CCEP Settings
              </StatefulButton>
              <Button variant="outline" onClick={reset} disabled={!isAdmin}>
                <RotateCcw size={14} className="mr-1.5" />
                Reset
              </Button>
              {settings && (
                <span className="text-xs text-muted-foreground ml-2">Last updated: {new Date(settings.updatedAt).toLocaleString()}</span>
              )}
            </div>

            {/* SLA Policy Editor */}
            <Card id="sla-policy">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="flex items-center gap-2">
                    <Clock size={15} className="text-blue-600" />
                    SLA Response Targets (Hours)
                  </CardTitle>
                  <Link href="/sla" className="text-xs font-medium text-blue-600 hover:underline inline-flex items-center gap-1">
                    Open SLA Guard <ArrowRight size={12} />
                  </Link>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { label: "P1 / Critical", value: slaP1, set: setSlaP1 },
                    { label: "P2 / High", value: slaP2, set: setSlaP2 },
                    { label: "P3 / Medium", value: slaP3, set: setSlaP3 },
                    { label: "P4 / Low", value: slaP4, set: setSlaP4 },
                  ].map((item) => (
                    <div key={item.label} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                      <label className="text-xs font-semibold text-slate-800 block">{item.label}</label>
                      <div className="flex items-center gap-2">
                        <Input
                          type="number"
                          min="0.5"
                          step="0.5"
                          value={item.value}
                          onChange={(e) => item.set(e.target.value)}
                          disabled={!isAdmin}
                          className="h-8 text-xs"
                        />
                        <span className="text-xs text-slate-500">hrs</span>
                      </div>
                    </div>
                  ))}
                </div>
                <StatefulButton
                  size="sm"
                  loading={savingSla}
                  succeeded={savedSla}
                  loadingLabel="Saving SLA…"
                  disabled={!isAdmin}
                  onClick={saveSlaPolicy}
                >
                  <Save size={13} className="mr-1.5" />
                  Save SLA Policy
                </StatefulButton>
              </CardContent>
            </Card>

            {/* Workstation Remediation Agent Enrollment */}
            <Card id="workstation-agent">
              <CardHeader>
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <CardTitle className="flex items-center gap-2">
                    <Laptop size={15} className="text-blue-600" />
                    Workstation Remediation Agent ({devices.length} enrolled)
                  </CardTitle>
                  {isAdmin && (
                    <Button size="sm" variant="outline" onClick={issueEnrollmentCode} disabled={enrolling}>
                      {enrolling ? "Generating…" : "Generate One-Time Enrollment Code"}
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  Enrolled workstation agents poll outbound over HTTPS and execute HMAC-SHA256 signed allowlisted network repair actions for VPN/DNS tickets.
                </p>

                {enrollment && (
                  <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-blue-900">One-Time Enrollment Command (expires {new Date(enrollment.expiresAt).toLocaleTimeString()})</span>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        onClick={() =>
                          copyText(
                            `node agent/nexagent-agent.mjs --enroll ${enrollment.code} --server ${API_BASE}`,
                            "enroll-cmd"
                          )
                        }
                      >
                        {copiedKey === "enroll-cmd" ? <CheckCircle2 size={13} className="text-emerald-600 mr-1" /> : <Copy size={13} className="mr-1" />}
                        {copiedKey === "enroll-cmd" ? "Copied" : "Copy"}
                      </Button>
                    </div>
                    <code className="block font-mono text-[11px] bg-white border border-blue-200 rounded p-2 break-all text-slate-900">
                      node agent/nexagent-agent.mjs --enroll {enrollment.code} --server {API_BASE}
                    </code>
                  </div>
                )}

                {devices.length === 0 ? (
                  <p className="text-xs text-slate-500 py-2">No workstation agents enrolled yet.</p>
                ) : (
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg bg-white">
                    {devices.map((d) => (
                      <div key={d.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                        <div>
                          <p className="font-semibold text-slate-900">{d.name}</p>
                          <p className="text-[11px] font-mono text-slate-500">{d.id} · {d.platform}</p>
                        </div>
                        <span className="text-[11px] text-slate-600 font-mono">
                          {d.lastSeenAt ? `Last seen ${new Date(d.lastSeenAt).toLocaleString()}` : "Never seen"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Live Connector & Execution Readiness */}
            {connectorState && (
              <Card id="connector-readiness">
                <CardHeader>
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <CardTitle className="flex items-center gap-2">
                      <Server size={15} className="text-blue-600" />
                      Live Connector &amp; Execution Readiness
                    </CardTitle>
                    <Badge variant={connectorState.executionMode === "auto" ? "default" : "secondary"}>
                      Mode: {connectorState.executionMode.toUpperCase()}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <p className="text-xs text-muted-foreground">{connectorState.shadowNote}</p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {connectorState.connectors.map((c) => (
                      <div key={c.id} className="p-3 rounded-lg border border-slate-200 bg-white space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900">{c.name}</span>
                          <span className={`font-mono text-[10px] font-semibold px-2 py-0.5 rounded border ${
                            c.mode.includes("LIVE") || c.mode === "MCP_STDIO" || c.mode === "LOCAL" || c.mode === "AGENT"
                              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                              : c.mode === "SHADOW_READY"
                                ? "bg-amber-50 border-amber-200 text-amber-800"
                                : "bg-slate-50 border-slate-200 text-slate-700"
                          }`}>
                            {c.mode}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500">{c.category}{c.platform ? ` · ${c.platform}` : ""}</p>
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {c.capabilities.slice(0, 5).map((cap) => (
                            <span key={cap} className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-700">
                              {cap}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* CMDB Service Dependency Topology */}
            {cmdbNodes.length > 0 && (
              <Card id="cmdb-topology">
                <CardHeader>
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <CardTitle className="flex items-center gap-2">
                      <Network size={15} className="text-blue-600" />
                      CMDB Service Dependency Graph ({cmdbNodes.length} services)
                    </CardTitle>
                    {isAdmin && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={cmdbBusy}
                        onClick={async () => {
                          setCmdbBusy(true);
                          try {
                            const res = await api.settings.updateCmdb({ reset: true });
                            setCmdbNodes(res.nodes);
                          } finally {
                            setCmdbBusy(false);
                          }
                        }}
                      >
                        Reset Default Topology
                      </Button>
                    )}
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <p className="text-xs text-muted-foreground">
                    CCEP checks this service dependency graph during triage, incident response, and prod builds to compute downstream blast radius before executing automated changes.
                  </p>
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg bg-white">
                    {cmdbNodes.map((node) => (
                      <div key={node.id} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-slate-900">{node.name}</span>
                            <span className="font-mono text-[10px] text-slate-500">{node.id}</span>
                            <span className={`font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                              node.tier === "CRITICAL_CORE" || node.tier === "HIGH_DEPENDENCY"
                                ? "bg-rose-50 border-rose-200 text-rose-800"
                                : "bg-emerald-50 border-emerald-200 text-emerald-800"
                            }`}>
                              {node.tier}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-600">{node.description}</p>
                          {(node.dependedBy.length > 0 || node.dependsOn.length > 0) && (
                            <p className="text-[10px] font-mono text-slate-500">
                              {node.dependsOn.length > 0 ? `Depends on: ${node.dependsOn.join(", ")}` : ""}
                              {node.dependsOn.length > 0 && node.dependedBy.length > 0 ? " · " : ""}
                              {node.dependedBy.length > 0 ? `Impacts: ${node.dependedBy.join(", ")}` : ""}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-700">
                            Rev Floor {node.reversibilityFloor.toFixed(2)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}
          </>
        )}
      </div>
  );
}
