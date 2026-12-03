"use client";

import { useEffect, useState } from "react";
import { PipelinePageShell } from "@/components/PipelinePageShell";
import { Input } from "@/components/ui/input";
import { api, type MergeGatePRScenario } from "@/lib/api";
import { GitMerge, ChevronDown, ChevronRight, Radio, ShieldCheck, Globe, Store } from "lucide-react";
import { LivePublicFeedPanel } from "@/components/LivePublicFeedPanel";
import { LiveTargetCustomerPanel } from "@/components/LiveTargetCustomerPanel";

const FALLBACK_PRS = [
  { n: 42,  b: "docs/update-readme",   label: "PR #42 — README update (low risk, safe to auto-merge)" },
  { n: 87,  b: "fix/user-profile-null",label: "PR #87 — Null pointer hotfix (low risk)" },
  { n: 99,  b: "feature/pci-refactor", label: "PR #99 — PCI refactor payments/ (high risk)" },
  { n: 112, b: "feature/oauth2-pkce",  label: "PR #112 — OAuth2 PKCE auth/ (high risk, CI failing)" },
];

export default function MergeGatePage() {
  const [mode, setMode] = useState<"demo" | "live_public" | "live_target" | "custom">("demo");
  const [liveFeedItem, setLiveFeedItem] = useState<Record<string, unknown> | null>(null);
  const [liveFeedIndex, setLiveFeedIndex] = useState(0);
  const [targetPrPreview, setTargetPrPreview] = useState<MergeGatePRScenario | undefined>(undefined);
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

    if (typeof window !== "undefined") {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get("target") === "true") {
        setMode("live_target");
      }
      const qBranch = qs.get("branch");
      const qPr = qs.get("prNumber");
      if (qBranch || qPr) {
        setMode("custom");
        if (qBranch) setPr((prev) => ({ ...prev, b: qBranch }));
        if (qPr) setCustomPrNumber(qPr);
      }
    }
  }, []);

  function applyLiveItem(item: Record<string, unknown>, idx: number) {
    setLiveFeedItem(item);
    setLiveFeedIndex(idx);
    const num = Number(item.prNumber ?? 1);
    const br = typeof item.branch === "string" ? item.branch : "feature";
    setCustomPrNumber(String(num));
    setPr({ n: num, b: br, label: `PR #${num}` });
  }

  const isCustom = mode === "custom";
  const activePrNumber =
    mode === "live_public" && liveFeedItem
      ? Number(liveFeedItem.prNumber ?? 1)
      : mode === "live_target" && targetPrPreview
        ? targetPrPreview.prNumber
        : isCustom
          ? parseInt(customPrNumber, 10) || 1
          : pr.n;
  const activeBranch =
    mode === "live_public" && liveFeedItem && typeof liveFeedItem.branch === "string"
      ? liveFeedItem.branch
      : mode === "live_target" && targetPrPreview
        ? targetPrPreview.branch
        : pr.b;
  const selectedScenario = mode === "demo" ? scenarios.find((s) => s.prNumber === pr.n) : undefined;
  const previewPR: MergeGatePRScenario | undefined =
    selectedScenario ??
    (mode === "live_target"
      ? targetPrPreview
      : mode === "live_public" && liveFeedItem
        ? {
            prNumber: Number(liveFeedItem.prNumber ?? 1),
            title: String(liveFeedItem.title ?? "Live PR"),
            author: String(liveFeedItem.author ?? "contributor"),
            branch: String(liveFeedItem.branch ?? "feature"),
            baseBranch: String(liveFeedItem.baseBranch ?? "main"),
            filesChanged: Number(liveFeedItem.filesChanged ?? 1),
            additions: Number(liveFeedItem.additions ?? 0),
            deletions: Number(liveFeedItem.deletions ?? 0),
            reviewsRequired: Number(liveFeedItem.reviewsRequired ?? 1),
            ciStatus: String(liveFeedItem.ciStatus ?? "success"),
            riskLevel: String(liveFeedItem.riskLevel ?? "low"),
            touchedModules: Array.isArray(liveFeedItem.touchedModules)
              ? (liveFeedItem.touchedModules as unknown[]).map(String)
              : [],
            description: String(liveFeedItem.description ?? ""),
            headSha: typeof liveFeedItem.headSha === "string" ? liveFeedItem.headSha : "",
            diffPreview: typeof liveFeedItem.diffPreview === "string" ? liveFeedItem.diffPreview : undefined,
          }
        : undefined);

  return (
    <PipelinePageShell
      title="MergeGate PR Review"
      pipelineType="MERGEGATE"
      icon={<GitMerge size={15} />}
      description="Fetch PR & code diff → scan added lines for secrets → assess module risk & CI → verify 5 merge preconditions → CCEP → squash-merge or route to senior review"
      buildPayload={() => ({
        pipelineType: "MERGEGATE",
        ticketTitle: `MergeGate PR #${activePrNumber}`,
        ticketDescription: previewPR
          ? `${previewPR.title}: ${previewPR.description}`
          : `Review PR #${activePrNumber} on branch ${activeBranch}`,
        actionType: "auto_merge_pr",
        metadata: {
          prNumber: activePrNumber,
          branch: activeBranch,
          ...(mode === "live_public" && liveFeedItem
            ? { livePublicReadOnly: true, liveFeedItem }
            : mode === "live_target"
              ? { liveTarget: true }
              : {}),
        },
      })}
      decisionLabel={(d) => (d === "AUTO_RESOLVE" ? "AUTO-MERGED" : "SENIOR REVIEW REQUIRED")}
      issuePreview={
        <div className="space-y-2.5 text-xs">
          {previewPR ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">
                  PR #{previewPR.prNumber}: {previewPR.title}
                </span>
                <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                  <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                    Author: <strong className="text-slate-900">{previewPR.author}</strong>
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded border ${
                      previewPR.ciStatus === "success"
                        ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                        : "bg-red-50 border-red-200 text-red-800"
                    }`}
                  >
                    CI: <strong>{previewPR.ciStatus}</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                    Diff: <strong className="text-slate-900">{previewPR.filesChanged} files (+{previewPR.additions}/-{previewPR.deletions})</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                    Base: <strong className="text-slate-900">{previewPR.baseBranch}</strong>
                  </span>
                </div>
              </div>
              <p className="text-slate-700 break-words">{previewPR.description}</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-600 font-medium">Touched modules:</span>
                {previewPR.touchedModules.map((m) => (
                  <span key={m} className="font-mono text-[11px] px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-800">
                    {m}
                  </span>
                ))}
              </div>
              {previewPR.diffPreview && (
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
                      {previewPR.diffPreview}
                    </pre>
                  )}
                </div>
              )}
            </>
          ) : (
            <p className="text-xs text-slate-700">
              {isCustom
                ? `Live GitHub PR lookup will fetch PR #${activePrNumber} files, head SHA (TOCTOU guard), CI status, and unified diff during step 1.`
                : `PR #${activePrNumber} (${activeBranch}) ready for risk & precondition scan.`}
            </p>
          )}
          <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
            <ShieldCheck size={13} className="text-blue-600 shrink-0" />
            <span>Hard auto-merge gates:</span>
            <span className="font-mono px-1.5 py-0.5 rounded bg-white border border-slate-200">CI green</span>
            <span className="font-mono px-1.5 py-0.5 rounded bg-white border border-slate-200">≤20 files &amp; ≤500 lines</span>
            <span className="font-mono px-1.5 py-0.5 rounded bg-white border border-slate-200">0 secret/injection flags</span>
            <span className="font-mono px-1.5 py-0.5 rounded bg-white border border-slate-200">unprotected base</span>
          </div>
        </div>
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
              Live Public GitHub PRs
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
              Configured Repo PR
            </button>
          </div>

          {mode === "live_public" ? (
            <LivePublicFeedPanel<Record<string, unknown>>
              pipelineType="MERGEGATE"
              showRepoInput
              defaultRepo="expressjs/express"
              selectedIndex={liveFeedIndex}
              disabled={disabled}
              renderBadge={(item) => `PR #${String(item.prNumber ?? "")}`}
              renderTitle={(item) => String(item.title ?? "Open Pull Request")}
              renderMeta={(item) =>
                `${String(item.author ?? "")} · ${String(item.filesChanged ?? 0)} files · CI ${String(item.ciStatus ?? "unknown")}`
              }
              onFeedLoaded={(items) => {
                if (items.length > 0) applyLiveItem(items[0], 0);
              }}
              onSelect={applyLiveItem}
            />
          ) : mode === "live_target" ? (
            <LiveTargetCustomerPanel
              pipelineType="MERGEGATE"
              disabled={disabled}
              selectedRefId={String(activePrNumber)}
              onSelect={(sel) => {
                const targetPr = sel.extra?.pr as MergeGatePRScenario | undefined;
                if (targetPr) {
                  setTargetPrPreview(targetPr);
                  setCustomPrNumber(String(targetPr.prNumber));
                  setPr({ n: targetPr.prNumber, b: targetPr.branch, label: `PR #${targetPr.prNumber}` });
                }
              }}
            />
          ) : (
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
              <label className="text-xs font-medium text-slate-700">PR Head Branch</label>
              <Input
                value={pr.b}
                placeholder="e.g. feature/demo"
                onChange={(e) => setPr({ ...pr, b: e.target.value })}
                disabled={disabled}
              />
            </div>
          </div>
          )}
        </div>
      )}
    />
  );
}
