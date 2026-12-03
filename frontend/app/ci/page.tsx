"use client";

import { useEffect, useState } from "react";
import { PipelinePageShell } from "@/components/PipelinePageShell";
import { Input } from "@/components/ui/input";
import { api, type CIRunScenario } from "@/lib/api";
import { GitBranch } from "lucide-react";

const FALLBACK_RUNS = [
  { id: "RUN-1001", b: "feature/payment-refactor", label: "RUN-1001 — Payment tests failing (regression)" },
  { id: "RUN-1002", b: "main",                     label: "RUN-1002 — Network timeout (flaky)" },
  { id: "RUN-1003", b: "feature/user-dashboard",   label: "RUN-1003 — E2E dashboard timeout (regression)" },
  { id: "RUN-1004", b: "main",                     label: "RUN-1004 — Security scan false positive (flaky)" },
];

export default function CITriagePage() {
  const [isCustom, setIsCustom] = useState(false);
  const [customRunId, setCustomRunId] = useState("");
  const [runId, setRunId] = useState(FALLBACK_RUNS[0].id);
  const [branch, setBranch] = useState(FALLBACK_RUNS[0].b);
  const [scenarios, setScenarios] = useState<CIRunScenario[]>([]);

  useEffect(() => {
    api.pipelines
      .scenarios<CIRunScenario>("CI_TRIAGE")
      .then((res) => {
        if (Array.isArray(res.scenarios)) setScenarios(res.scenarios);
      })
      .catch(() => {});
  }, []);

  const activeRunId = isCustom ? (customRunId ? `RUN-${customRunId}` : "RUN-1") : runId;
  const selectedScenario = !isCustom ? scenarios.find((s) => s.runId === runId) : undefined;

  return (
    <PipelinePageShell
      title="CI Test Triage Pipeline"
      icon={<GitBranch size={15} />}
      description="Fetch CI run → query flakiness history → Dual-LLM failure analysis (flaky vs regression) → guardrails → CCEP → auto-retry or block PR & alert team"
      buildPayload={() => ({
        pipelineType: "CI_TRIAGE",
        ticketTitle: `CI Triage: ${activeRunId} on ${branch}`,
        ticketDescription: selectedScenario
          ? `${selectedScenario.workflowName}: ${selectedScenario.failedTests.join(", ")} — ${selectedScenario.errorLogs}`
          : `CI run ${activeRunId} failed on branch ${branch}`,
        actionType: "status_change",
        metadata: { ciRunId: activeRunId, branch },
      })}
      decisionLabel={(d) => (d === "AUTO_RESOLVE" ? "FLAKY — AUTO RETRY" : "REGRESSION — ESCALATE")}
      issuePreview={
        selectedScenario ? (
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                CI Run {selectedScenario.runId} — <span className="font-mono">{selectedScenario.workflowName}</span>
              </span>
              <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                  Tests: <strong className="text-slate-900">{selectedScenario.passedTests}/{selectedScenario.totalTests} passed</strong>
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                  Commit: <strong className="text-slate-900">{selectedScenario.commit}</strong>
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                  Trigger: <strong className="text-slate-900">{selectedScenario.triggeredBy}</strong>
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-slate-600 font-medium">Failed tests:</span>
              {selectedScenario.failedTests.map((t) => (
                <span key={t} className="font-mono text-[11px] px-2 py-0.5 rounded bg-red-50 border border-red-200 text-red-800">
                  {t}
                </span>
              ))}
            </div>
            <pre className="font-mono text-[11px] bg-white border border-slate-200 rounded p-2 text-slate-800 whitespace-pre-wrap break-words">
              {selectedScenario.errorLogs}
            </pre>
          </div>
        ) : (
          <p className="text-xs text-slate-700">
            {isCustom
              ? `Live GitHub Actions lookup will fetch failing workflow steps & job logs for ${activeRunId} on branch "${branch}" during step 1.`
              : `Preset ${activeRunId} on branch "${branch}" ready to analyze.`}
          </p>
        )
      }
      controls={({ disabled }) => (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer font-medium text-slate-800">
              <input
                type="radio"
                name="ci-mode"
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
                name="ci-mode"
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
                <label className="text-xs font-medium text-slate-700">Select Failing CI Run</label>
                <select
                  className="w-full h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  value={runId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setRunId(nextId);
                    const sc = scenarios.find((x) => x.runId === nextId);
                    const fb = FALLBACK_RUNS.find((x) => x.id === nextId);
                    if (sc) setBranch(sc.branch);
                    else if (fb) setBranch(fb.b);
                  }}
                  disabled={disabled}
                >
                  {(scenarios.length > 0
                    ? scenarios.map((s) => ({
                        id: s.runId,
                        label: `${s.runId} — ${s.workflowName} (${s.failedTests.length} failed)`,
                      }))
                    : FALLBACK_RUNS
                  ).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">GitHub Actions Run ID</label>
                <Input
                  placeholder="e.g. 40212839530"
                  value={customRunId}
                  onChange={(e) => setCustomRunId(e.target.value)}
                  disabled={disabled}
                />
              </div>
            )}
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Branch</label>
              <Input
                value={branch}
                placeholder="e.g. main or feature/branch"
                onChange={(e) => setBranch(e.target.value)}
                disabled={disabled}
              />
            </div>
          </div>
        </div>
      )}
    />
  );
}
