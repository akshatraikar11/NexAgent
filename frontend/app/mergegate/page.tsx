"use client";

import { useEffect, useState } from "react";
import { PipelinePageShell } from "@/components/PipelinePageShell";
import { Input } from "@/components/ui/input";
import { api, type MergeGatePRScenario } from "@/lib/api";
import { GitMerge, ChevronDown, ChevronRight } from "lucide-react";

const FALLBACK_PRS = [
  { n: 42,  b: "docs/update-readme",   label: "PR #42 — README update (low risk, safe to auto-merge)" },
  { n: 87,  b: "fix/user-profile-null",label: "PR #87 — Null pointer hotfix (low risk)" },
  { n: 99,  b: "feature/pci-refactor", label: "PR #99 — PCI refactor payments/ (high risk)" },
  { n: 112, b: "feature/oauth2-pkce",  label: "PR #112 — OAuth2 PKCE auth/ (high risk, CI failing)" },
];

export default function MergeGatePage() {
  const [isCustom, setIsCustom] = useState(false);
  const [customPrNumber, setCustomPrNumber] = useState("1");
  const [pr, setPr] = useState(FALLBACK_PRS[0]);
  const [scenarios, setScenarios] = useState<MergeGatePRScenario[]>([]);
  const [showDiff, setShowDiff] = useState(false);

  useEffect(() => {
    api.pipelines
      .scenarios<MergeGatePRScenario>("MERGEGATE")
      .then((res) => {
        if (Array.isArray(res.scenarios)) setScenarios(res.scenarios);
      })
      .catch(() => {});
  }, []);

  const activePrNumber = isCustom ? (parseInt(customPrNumber, 10) || 1) : pr.n;
  const activeBranch = pr.b;
  const selectedScenario = !isCustom ? scenarios.find((s) => s.prNumber === pr.n) : undefined;

  return (
    <PipelinePageShell
      title="MergeGate PR Review"
      icon={<GitMerge size={15} />}
      description="Fetch PR & code diff → scan added lines for secrets → assess module risk & CI → verify 5 merge preconditions → CCEP → squash-merge or route to senior review"
      buildPayload={() => ({
        pipelineType: "MERGEGATE",
        ticketTitle: `MergeGate PR #${activePrNumber}`,
        ticketDescription: selectedScenario
          ? `${selectedScenario.title}: ${selectedScenario.description}`
          : `Review PR #${activePrNumber} on branch ${activeBranch}`,
        actionType: "auto_merge_pr",
        metadata: { prNumber: activePrNumber, branch: activeBranch },
      })}
      decisionLabel={(d) => (d === "AUTO_RESOLVE" ? "AUTO-MERGED" : "SENIOR REVIEW REQUIRED")}
      issuePreview={
        selectedScenario ? (
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                PR #{selectedScenario.prNumber}: {selectedScenario.title}
              </span>
              <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                  Author: <strong className="text-slate-900">{selectedScenario.author}</strong>
                </span>
                <span
                  className={`px-2 py-0.5 rounded border ${
                    selectedScenario.ciStatus === "success"
                      ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                      : "bg-red-50 border-red-200 text-red-800"
                  }`}
                >
                  CI: <strong>{selectedScenario.ciStatus}</strong>
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                  Diff: <strong className="text-slate-900">{selectedScenario.filesChanged} files (+{selectedScenario.additions}/-{selectedScenario.deletions})</strong>
                </span>
              </div>
            </div>
            <p className="text-slate-700 break-words">{selectedScenario.description}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-slate-600 font-medium">Touched modules:</span>
              {selectedScenario.touchedModules.map((m) => (
                <span key={m} className="font-mono text-[11px] px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-800">
                  {m}
                </span>
              ))}
            </div>
            {selectedScenario.diffPreview && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowDiff((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:text-blue-800 cursor-pointer"
                >
                  {showDiff ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  {showDiff ? "Hide unified diff preview" : "Show unified diff preview"}
                </button>
                {showDiff && (
                  <pre className="mt-1.5 font-mono text-[11px] bg-white border border-slate-200 rounded p-2 text-slate-800 whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
                    {selectedScenario.diffPreview}
                  </pre>
                )}
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-700">
            {isCustom
              ? `Live GitHub PR lookup will fetch PR #${activePrNumber} files, commit SHA, CI status, and unified diff during step 1.`
              : `PR #${activePrNumber} (${activeBranch}) ready for risk & precondition scan.`}
          </p>
        )
      }
      controls={({ disabled }) => (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer font-medium text-slate-800">
              <input
                type="radio"
                name="pr-mode"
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
                name="pr-mode"
                checked={isCustom}
                onChange={() => setIsCustom(true)}
                disabled={disabled}
                className="text-blue-600"
              />
              Live GitHub PR (Configured Repo)
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {!isCustom ? (
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Select Pull Request</label>
                <select
                  className="w-full h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  value={pr.n}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    const sc = scenarios.find((x) => x.prNumber === num);
                    const fb = FALLBACK_PRS.find((x) => x.n === num);
                    if (sc) setPr({ n: sc.prNumber, b: sc.branch, label: `PR #${sc.prNumber}` });
                    else if (fb) setPr(fb);
                  }}
                  disabled={disabled}
                >
                  {(scenarios.length > 0
                    ? scenarios.map((s) => ({
                        n: s.prNumber,
                        label: `PR #${s.prNumber} — ${s.title} (${s.riskLevel} risk, CI ${s.ciStatus})`,
                      }))
                    : FALLBACK_PRS
                  ).map((p) => (
                    <option key={p.n} value={p.n}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Real GitHub PR Number</label>
                <Input
                  type="number"
                  min="1"
                  placeholder="e.g. 1"
                  value={customPrNumber}
                  onChange={(e) => setCustomPrNumber(e.target.value)}
                  disabled={disabled}
                />
              </div>
            )}
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Target Branch</label>
              <Input
                value={pr.b}
                placeholder="e.g. main or feature/demo"
                onChange={(e) => setPr({ ...pr, b: e.target.value })}
                disabled={disabled}
              />
            </div>
          </div>
        </div>
      )}
    />
  );
}
