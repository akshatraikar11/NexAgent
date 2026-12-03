"use client";

import { useEffect, useState } from "react";
import { PipelinePageShell } from "@/components/PipelinePageShell";
import { Input } from "@/components/ui/input";
import { api, type CIRunScenario } from "@/lib/api";
import { GitBranch, Radio, Globe, Store } from "lucide-react";
import { LivePublicFeedPanel } from "@/components/LivePublicFeedPanel";
import { LiveTargetCustomerPanel } from "@/components/LiveTargetCustomerPanel";

const FALLBACK_RUNS = [
  { id: "RUN-1001", b: "feature/payment-refactor", label: "RUN-1001 — Payment tests failing (regression)" },
  { id: "RUN-1002", b: "main",                     label: "RUN-1002 — Network timeout (flaky)" },
  { id: "RUN-1003", b: "feature/user-dashboard",   label: "RUN-1003 — E2E dashboard timeout (regression)" },
  { id: "RUN-1004", b: "main",                     label: "RUN-1004 — Security scan false positive (flaky)" },
];

export default function CITriagePage() {
  const [mode, setMode] = useState<"demo" | "live_public" | "live_target" | "custom">("demo");
  const [liveFeedItem, setLiveFeedItem] = useState<Record<string, unknown> | null>(null);
  const [liveFeedIndex, setLiveFeedIndex] = useState(0);
  const [customRunId, setCustomRunId] = useState("");
  const [runId, setRunId] = useState(FALLBACK_RUNS[0].id);
  const [branch, setBranch] = useState(FALLBACK_RUNS[0].b);
  const [customTest, setCustomTest] = useState("NetworkTest.connectionTimeout");
  const [customLogs, setCustomLogs] = useState("ETIMEDOUT: Connection timed out after 5000ms");
  const [scenarios, setScenarios] = useState<CIRunScenario[]>([]);

  useEffect(() => {
    api.pipelines
      .scenarios<CIRunScenario>("CI_TRIAGE")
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
      const qRunId = qs.get("runId");
      if (qBranch || qWorkflow || qRunId) {
        setMode("custom");
        if (qBranch) setBranch(qBranch);
        if (qRunId) setCustomRunId(qRunId);
        if (qWorkflow) setCustomTest(qWorkflow);
      }
    }
  }, []);

  function applyLiveItem(item: Record<string, unknown>, idx: number) {
    setLiveFeedItem(item);
    setLiveFeedIndex(idx);
    if (typeof item.runId === "string") setRunId(item.runId);
    if (typeof item.branch === "string") setBranch(item.branch);
    if (Array.isArray(item.failedTests) && item.failedTests.length > 0) {
      setCustomTest(String(item.failedTests[0]));
    }
    if (typeof item.errorLogs === "string") setCustomLogs(item.errorLogs);
  }

  const isCustom = mode === "custom";
  const trimmedCustom = customRunId.trim();
  const activeRunId =
    mode === "live_public" && liveFeedItem
      ? String(liveFeedItem.runId ?? runId)
      : mode === "live_target"
        ? runId
        : isCustom
          ? trimmedCustom
            ? /^(RUN|FF-RUN)-/i.test(trimmedCustom)
              ? trimmedCustom
              : `RUN-${trimmedCustom}`
            : "RUN-CUSTOM-1"
          : runId;
  const selectedScenario = mode === "demo" ? scenarios.find((s) => s.runId === runId) : undefined;

  return (
    <PipelinePageShell
      title="CI Test Triage Pipeline"
      pipelineType="CI_TRIAGE"
      icon={<GitBranch size={15} />}
      description="Fetch CI run → query flakiness history → Dual-LLM failure analysis (flaky vs regression) → guardrails → CCEP → auto-retry or block PR & alert team"
      buildPayload={() => ({
        pipelineType: "CI_TRIAGE",
        ticketTitle: `CI Triage: ${activeRunId} on ${branch}`,
        ticketDescription: selectedScenario
          ? `${selectedScenario.workflowName}: ${selectedScenario.failedTests.join(", ")} — ${selectedScenario.errorLogs}`
          : customLogs,
        actionType: "status_change",
        metadata: {
          ciRunId: activeRunId,
          branch,
          ...(mode === "live_public" && liveFeedItem
            ? { livePublicReadOnly: true, liveFeedItem }
            : mode === "live_target"
              ? { liveTarget: true }
              : isCustom
                ? {
                    customInput: true,
                    errorLogs: customLogs,
                    failedTests: customTest.trim() ? [customTest.trim()] : undefined,
                  }
                : {}),
        },
      })}
      decisionLabel={(d) => (d === "AUTO_RESOLVE" ? "FLAKY — AUTO RETRY" : "REGRESSION — ESCALATE")}
      issuePreview={
        mode === "live_public" && liveFeedItem ? (
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                {String(liveFeedItem.runId ?? activeRunId)} —{" "}
                <span className="font-mono">{String(liveFeedItem.workflowName ?? "ci.yml")}</span>
              </span>
              <span className="px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-800 font-mono text-[11px]">
                {String(liveFeedItem.repo ?? "public repo")} · {String(liveFeedItem.branch ?? branch)}
              </span>
            </div>
            <pre className="font-mono text-[11px] bg-white border border-slate-200 rounded p-2 text-slate-800 whitespace-pre-wrap break-words">
              {String(liveFeedItem.errorLogs ?? customLogs)}
            </pre>
          </div>
        ) : selectedScenario ? (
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
              ? `Will inspect GitHub Actions run ${activeRunId} on branch "${branch}" (or evaluate the custom test failure logs below if no live run matches).`
              : `Preset ${activeRunId} on branch "${branch}" ready to analyze.`}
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
              Live Public GitHub Actions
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
              Custom / Configured Run
            </button>
          </div>

          {mode === "live_public" ? (
            <LivePublicFeedPanel<Record<string, unknown>>
              pipelineType="CI_TRIAGE"
              showRepoInput
              defaultRepo="expressjs/express"
              selectedIndex={liveFeedIndex}
              disabled={disabled}
              renderBadge={(item) => String(item.runId ?? "RUN")}
              renderTitle={(item) => String(item.errorLogs ?? item.workflowName ?? "Failed CI run")}
              renderMeta={(item) =>
                `${String(item.workflowName ?? "ci.yml")} · ${String(item.branch ?? "main")}`
              }
              onFeedLoaded={(items) => {
                if (items.length > 0) applyLiveItem(items[0], 0);
              }}
              onSelect={applyLiveItem}
            />
          ) : mode === "live_target" ? (
            <LiveTargetCustomerPanel
              pipelineType="CI_TRIAGE"
              disabled={disabled}
              selectedRefId={runId}
              onSelect={(sel) => {
                setRunId(sel.refId);
                if (sel.extra?.branch) setBranch(String(sel.extra.branch));
                setCustomLogs(sel.description);
              }}
            />
          ) : (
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
                  placeholder="e.g. 40212839530 or RUN-1002"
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
          )}

          {isCustom && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Failed Test Name</label>
                <Input
                  value={customTest}
                  onChange={(e) => setCustomTest(e.target.value)}
                  disabled={disabled}
                  placeholder="e.g. CheckoutTest.retry"
                />
              </div>
              <div className="space-y-1 md:col-span-2">
                <label className="text-xs font-medium text-slate-700">Failure Log Snippet</label>
                <Input
                  value={customLogs}
                  onChange={(e) => setCustomLogs(e.target.value)}
                  disabled={disabled}
                  placeholder="e.g. ETIMEDOUT or AssertionError..."
                />
              </div>
            </div>
          )}
        </div>
      )}
    />
  );
}
