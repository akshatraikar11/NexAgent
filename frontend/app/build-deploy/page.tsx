"use client";

import { useEffect, useState } from "react";
import { PipelinePageShell } from "@/components/PipelinePageShell";
import { Input } from "@/components/ui/input";
import { api, type BuildScenario } from "@/lib/api";
import { Rocket } from "lucide-react";

const FALLBACK_BUILDS = [
  { id: "BUILD-501", w: "deploy-staging.yml",    label: "BUILD-501 — Docker registry timeout (transient)" },
  { id: "BUILD-502", w: "deploy-production.yml", label: "BUILD-502 — Missing ENV key (config error)" },
  { id: "BUILD-503", w: "deploy-production.yml", label: "BUILD-503 — DNS resolution failure (transient)" },
  { id: "BUILD-504", w: "build-docker.yml",      label: "BUILD-504 — TypeScript compile error (code)" },
];

export default function BuildDeployPage() {
  const [isCustom, setIsCustom] = useState(false);
  const [customRunId, setCustomRunId] = useState("");
  const [buildId, setBuildId] = useState(FALLBACK_BUILDS[0].id);
  const [workflow, setWorkflow] = useState(FALLBACK_BUILDS[0].w);
  const [scenarios, setScenarios] = useState<BuildScenario[]>([]);

  useEffect(() => {
    api.pipelines
      .scenarios<BuildScenario>("BUILD_DEPLOY")
      .then((res) => {
        if (Array.isArray(res.scenarios)) setScenarios(res.scenarios);
      })
      .catch(() => {});
  }, []);

  const activeBuildId = isCustom ? (customRunId ? `BUILD-${customRunId}` : "BUILD-1") : buildId;
  const selectedScenario = !isCustom ? scenarios.find((s) => s.buildId === buildId) : undefined;

  return (
    <PipelinePageShell
      title="Build / Deploy Triage"
      icon={<Rocket size={15} />}
      description="Fetch build → check transience history → classify failure (transient infra vs config vs code error) → CCEP → auto-retry or escalate to DevOps"
      buildPayload={() => ({
        pipelineType: "BUILD_DEPLOY",
        ticketTitle: `Build/Deploy: ${activeBuildId}`,
        ticketDescription: selectedScenario
          ? `${selectedScenario.workflow} [${selectedScenario.environment}]: ${selectedScenario.errorMessage}`
          : `Build ${activeBuildId} failed on workflow ${workflow}`,
        actionType: "prod_deploy",
        metadata: { buildId: activeBuildId, workflow },
      })}
      decisionLabel={(d) => (d === "AUTO_RESOLVE" ? "AUTO-RETRY" : "ESCALATE TO DEVOPS")}
      issuePreview={
        selectedScenario ? (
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
              ? `Live lookup will fetch workflow run ${activeBuildId} (${workflow}) error output during step 1.`
              : `Preset ${activeBuildId} on workflow "${workflow}" ready to inspect.`}
          </p>
        )
      }
      controls={({ disabled }) => (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer font-medium text-slate-800">
              <input
                type="radio"
                name="build-mode"
                checked={!isCustom}
                onChange={() => setIsCustom(false)}
                disabled={disabled}
                className="text-blue-600"
              />
              Demo Scenarios
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer font-medium text-emerald-800">
              <input
                type="radio"
                name="build-mode"
                checked={isCustom}
                onChange={() => setIsCustom(true)}
                disabled={disabled}
                className="text-blue-600"
              />
              Live GitHub Actions Run (Configured Repo)
            </label>
          </div>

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
                  placeholder="e.g. 11570766522 or 1"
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
        </div>
      )}
    />
  );
}
