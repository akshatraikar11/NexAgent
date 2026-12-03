"use client";

import { useEffect, useState } from "react";
import { PipelinePageShell } from "@/components/PipelinePageShell";
import { Input } from "@/components/ui/input";
import { api, type BuildScenario } from "@/lib/api";
import { Rocket, Radio, Globe, Store } from "lucide-react";
import { LivePublicFeedPanel } from "@/components/LivePublicFeedPanel";
import { LiveTargetCustomerPanel } from "@/components/LiveTargetCustomerPanel";

const FALLBACK_BUILDS = [
  { id: "BUILD-501", w: "deploy-staging.yml",    label: "BUILD-501 — Docker registry timeout (transient)" },
  { id: "BUILD-502", w: "deploy-production.yml", label: "BUILD-502 — Missing ENV key (config error)" },
  { id: "BUILD-503", w: "deploy-production.yml", label: "BUILD-503 — DNS resolution failure (transient)" },
  { id: "BUILD-504", w: "build-docker.yml",      label: "BUILD-504 — TypeScript compile error (code)" },
];

export default function BuildDeployPage() {
  const [mode, setMode] = useState<"demo" | "live_public" | "live_target" | "custom">("demo");
  const [liveFeedItem, setLiveFeedItem] = useState<Record<string, unknown> | null>(null);
  const [liveFeedIndex, setLiveFeedIndex] = useState(0);
  const [customRunId, setCustomRunId] = useState("");
  const [buildId, setBuildId] = useState(FALLBACK_BUILDS[0].id);
  const [workflow, setWorkflow] = useState(FALLBACK_BUILDS[0].w);
  const [customBranch, setCustomBranch] = useState("main");
  const [customEnv, setCustomEnv] = useState("staging");
  const [customErrorType, setCustomErrorType] = useState("transient_infra");
  const [customErrorMsg, setCustomErrorMsg] = useState("Docker registry timeout pulling base image after 3 retries");
  const [scenarios, setScenarios] = useState<BuildScenario[]>([]);

  useEffect(() => {
    api.pipelines
      .scenarios<BuildScenario>("BUILD_DEPLOY")
      .then((res) => {
        if (Array.isArray(res.scenarios)) setScenarios(res.scenarios);
      })
      .catch(() => {});

    if (typeof window !== "undefined") {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get("target") === "true") {
        setMode("live_target");
      }
      const qBranch = qs.get("branch");
      const qWorkflow = qs.get("workflow");
      const qBuildId = qs.get("buildId");
      if (qBranch || qWorkflow || qBuildId) {
        setMode("custom");
        if (qBranch) setCustomBranch(qBranch);
        if (qWorkflow) setWorkflow(qWorkflow);
        if (qBuildId) setCustomRunId(qBuildId);
      }
    }
  }, []);

  function applyLiveItem(item: Record<string, unknown>, idx: number) {
    setLiveFeedItem(item);
    setLiveFeedIndex(idx);
    if (typeof item.buildId === "string") setBuildId(item.buildId);
    if (typeof item.workflow === "string") setWorkflow(item.workflow);
    if (typeof item.branch === "string") setCustomBranch(item.branch);
    if (typeof item.environment === "string") setCustomEnv(item.environment);
    if (typeof item.errorType === "string") setCustomErrorType(item.errorType);
    if (typeof item.errorMessage === "string") setCustomErrorMsg(item.errorMessage);
  }

  const isCustom = mode === "custom";
  const trimmedCustom = customRunId.trim();
  const activeBuildId =
    mode === "live_public" && liveFeedItem
      ? String(liveFeedItem.buildId ?? buildId)
      : mode === "live_target"
        ? buildId
        : isCustom
          ? trimmedCustom
            ? /^(BUILD|FF-BUILD)-/i.test(trimmedCustom)
              ? trimmedCustom
              : `BUILD-${trimmedCustom}`
            : "BUILD-CUSTOM-1"
          : buildId;
  const selectedScenario = mode === "demo" ? scenarios.find((s) => s.buildId === buildId) : undefined;

  return (
    <PipelinePageShell
      title="Build / Deploy Triage"
      pipelineType="BUILD_DEPLOY"
      icon={<Rocket size={15} />}
      description="Fetch build → check transience history → classify failure (transient infra vs config vs code error) → CCEP → auto-retry or escalate to DevOps"
      buildPayload={() => ({
        pipelineType: "BUILD_DEPLOY",
        ticketTitle: `Build/Deploy: ${activeBuildId}`,
        ticketDescription: selectedScenario
          ? `${selectedScenario.workflow} [${selectedScenario.environment}]: ${selectedScenario.errorMessage}`
          : customErrorMsg,
        actionType: mode !== "demo" ? (customEnv === "production" ? "prod_deploy" : "status_change") : "prod_deploy",
        metadata: {
          buildId: activeBuildId,
          workflow,
          branch: customBranch,
          ...(mode === "live_public" && liveFeedItem
            ? { livePublicReadOnly: true, liveFeedItem }
            : mode === "live_target"
              ? { liveTarget: true }
              : isCustom
                ? {
                    customInput: true,
                    environment: customEnv,
                    errorType: customErrorType,
                    errorMessage: customErrorMsg,
                  }
                : {}),
        },
      })}
      decisionLabel={(d) => (d === "AUTO_RESOLVE" ? "AUTO-RETRY" : "ESCALATE TO DEVOPS")}
      issuePreview={
        mode === "live_public" && liveFeedItem ? (
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                {String(liveFeedItem.buildId ?? activeBuildId)} —{" "}
                <span className="font-mono">{String(liveFeedItem.workflow ?? workflow)}</span>
              </span>
              <span className="px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-800 font-mono text-[11px]">
                {String(liveFeedItem.repo ?? "public repo")} · {String(liveFeedItem.environment ?? customEnv)} · {String(liveFeedItem.errorType ?? customErrorType)}
              </span>
            </div>
            <pre className="font-mono text-[11px] bg-white border border-slate-200 rounded p-2 text-slate-800 whitespace-pre-wrap break-words">
              {String(liveFeedItem.errorMessage ?? customErrorMsg)}
            </pre>
          </div>
        ) : selectedScenario ? (
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                Build {selectedScenario.buildId} — <span className="font-mono">{selectedScenario.workflow}</span>
              </span>
              <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                <span
                  className={`px-2 py-0.5 rounded border ${
                    selectedScenario.environment === "production"
                      ? "bg-red-50 border-red-200 text-red-800"
                      : "bg-white border-slate-200 text-slate-700"
                  }`}
                >
                  Env: <strong>{selectedScenario.environment}</strong>
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                  Type: <strong className="text-slate-900">{selectedScenario.errorType}</strong>
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                  Branch: <strong className="text-slate-900">{selectedScenario.branch}</strong>
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                  Duration: <strong className="text-slate-900">{selectedScenario.duration}s</strong>
                </span>
              </div>
            </div>
            <pre className="font-mono text-[11px] bg-white border border-slate-200 rounded p-2 text-slate-800 whitespace-pre-wrap break-words">
              {selectedScenario.errorMessage}
            </pre>
          </div>
        ) : (
          <p className="text-xs text-slate-700">
            {isCustom
              ? `Will inspect GitHub Actions build ${activeBuildId} (${workflow}, ${customEnv}, branch ${customBranch}) or evaluate the custom error metadata below.`
              : `Preset ${activeBuildId} on workflow "${workflow}" ready to inspect.`}
          </p>
        )
      }
      controls={({ disabled }) => (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              disabled={disabled}
              onClick={() => setMode("demo")}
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
              Live Public GitHub Builds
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
              onClick={() => setMode("custom")}
              className={`inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border font-medium transition-colors cursor-pointer whitespace-nowrap ${
                mode === "custom"
                  ? "bg-blue-700 text-white border-blue-700"
                  : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
              }`}
            >
              <Radio size={13} />
              Custom / Configured Build
            </button>
          </div>

          {mode === "live_public" ? (
            <LivePublicFeedPanel<Record<string, unknown>>
              pipelineType="BUILD_DEPLOY"
              showRepoInput
              defaultRepo="expressjs/express"
              selectedIndex={liveFeedIndex}
              disabled={disabled}
              renderBadge={(item) => String(item.environment ?? "staging")}
              renderTitle={(item) => String(item.errorMessage ?? item.workflow ?? "Build Failure")}
              renderMeta={(item) =>
                `${String(item.buildId ?? "")} · ${String(item.workflow ?? "")} · ${String(item.errorType ?? "")}`
              }
              onFeedLoaded={(items) => {
                if (items.length > 0) applyLiveItem(items[0], 0);
              }}
              onSelect={applyLiveItem}
            />
          ) : mode === "live_target" ? (
            <LiveTargetCustomerPanel
              pipelineType="BUILD_DEPLOY"
              disabled={disabled}
              selectedRefId={buildId}
              onSelect={(sel) => {
                setBuildId(sel.refId);
                if (sel.extra?.workflow) setWorkflow(String(sel.extra.workflow));
                if (sel.extra?.branch) setCustomBranch(String(sel.extra.branch));
                const buildRec = sel.extra?.build as { environment?: string; errorMessage?: string } | undefined;
                if (buildRec?.environment) setCustomEnv(buildRec.environment);
                if (buildRec?.errorMessage) setCustomErrorMsg(buildRec.errorMessage);
              }}
            />
          ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {!isCustom ? (
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Select Build Failure</label>
                <select
                  className="w-full h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  value={buildId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setBuildId(nextId);
                    const sc = scenarios.find((x) => x.buildId === nextId);
                    const fb = FALLBACK_BUILDS.find((x) => x.id === nextId);
                    if (sc) setWorkflow(sc.workflow);
                    else if (fb) setWorkflow(fb.w);
                  }}
                  disabled={disabled}
                >
                  {(scenarios.length > 0
                    ? scenarios.map((s) => ({
                        id: s.buildId,
                        label: `${s.buildId} — ${s.workflow} [${s.environment}] (${s.errorType})`,
                      }))
                    : FALLBACK_BUILDS
                  ).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">GitHub Actions Run ID</label>
                <Input
                  placeholder="e.g. 11570766522 or BUILD-501"
                  value={customRunId}
                  onChange={(e) => setCustomRunId(e.target.value)}
                  disabled={disabled}
                />
              </div>
            )}
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Workflow File</label>
              <Input
                value={workflow}
                placeholder="e.g. ci.yml or deploy.yml"
                onChange={(e) => setWorkflow(e.target.value)}
                disabled={disabled}
              />
            </div>
          </div>
          )}

          {isCustom && (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Environment</label>
                <select
                  value={customEnv}
                  onChange={(e) => setCustomEnv(e.target.value)}
                  disabled={disabled}
                  className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                >
                  <option value="staging">staging</option>
                  <option value="production">production</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Failure Classification</label>
                <select
                  value={customErrorType}
                  onChange={(e) => setCustomErrorType(e.target.value)}
                  disabled={disabled}
                  className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                >
                  <option value="transient_infra">transient_infra</option>
                  <option value="config_error">config_error</option>
                  <option value="code_error">code_error</option>
                  <option value="dependency_error">dependency_error</option>
                </select>
              </div>
              <div className="space-y-1 md:col-span-2">
                <label className="text-xs font-medium text-slate-700">Build Error Message</label>
                <Input
                  value={customErrorMsg}
                  onChange={(e) => setCustomErrorMsg(e.target.value)}
                  disabled={disabled}
                  placeholder="Error message..."
                />
              </div>
            </div>
          )}
        </div>
      )}
    />
  );
}
