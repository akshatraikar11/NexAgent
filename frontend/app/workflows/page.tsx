"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api, type LiveFeedResponse, type PipelineRunSummary, type Settings } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import {
  GitMerge,
  GitBranch,
  Rocket,
  AlertTriangle,
  Ticket,
  ArrowRight,
  BookOpen,
  ShieldCheck,
  Network,
  Radio,
  Sparkles,
  ExternalLink,
  RefreshCw,
} from "lucide-react";

type WorkflowKey = "MERGEGATE" | "CI_TRIAGE" | "BUILD_DEPLOY" | "INCIDENT_RESPONSE" | "TICKET_TRIAGE";

interface WorkflowStageSpec {
  key: WorkflowKey;
  order: number;
  name: string;
  shortName: string;
  href: string;
  actionType: string;
  categoryMatch: string[];
  icon: React.ElementType;
  accent: string;
  itilRole: string;
  summary: string;
  itOpsReality: string;
  benchmarks: Array<{ stat: string; detail: string; source: string }>;
  nexagentBenefit: string[];
  upstream: Array<{ label: string; href: string }>;
  downstream: Array<{ label: string; href: string; reason: string }>;
}

const WORKFLOW_STAGES: WorkflowStageSpec[] = [
  {
    key: "MERGEGATE",
    order: 1,
    name: "MergeGate PR Review",
    shortName: "MergeGate",
    href: "/mergegate",
    actionType: "auto_merge_pr",
    categoryMatch: ["MERGEGATE"],
    icon: GitMerge,
    accent: "bg-indigo-600",
    itilRole: "ITIL Change Enablement · DevSecOps Pre-Merge Gate",
    summary: "Evaluates open pull requests, diffs, secret patterns, high-risk modules, CI state, and head SHA freshness before merge.",
    itOpsReality:
      "Modern software teams ship smaller commits continuously through protected branches and merge queues. AI coding assistants increase PR volume faster than senior reviewers can audit diffs (DORA's Velocity Paradox), pushing unvetted risk downstream.",
    benchmarks: [
      { stat: "Fail-Fast", detail: "Exposed API keys & tokens on public diffs can be scraped within minutes without automated diff secret scanning.", source: "GitHub Security" },
      { stat: "Velocity Paradox", detail: "Faster code authoring shifts the bottleneck to code review & testing unless low-risk PRs are safely fast-tracked.", source: "DORA Research" },
      { stat: "Queue Protection", detail: "Merge queues avoid broken main branches by batch-testing changes with strict pre-merge preconditions.", source: "GitHub Engineering" },
    ],
    nexagentBenefit: [
      "Enforces 5 hard merge preconditions (green CI, bounded diff size, zero secret/prompt-injection diff flags, unprotected base, TOCTOU SHA freshness).",
      "CCEP weights high-risk paths (`auth/`, `payments/`, `security/`) using action reversibility, routing sensitive PRs to human review while auto-merging safe updates.",
      "Hands off failing PR CI directly to CI Test Triage and successful merges directly to Build & Deploy.",
    ],
    upstream: [
      { label: "GitHub Pull Requests", href: "/mergegate" },
      { label: "CI Test Triage feedback", href: "/ci" },
    ],
    downstream: [
      { label: "CI Test Triage (on failing checks)", href: "/ci?workflow=ci.yml", reason: "Checks fail -> classify flaky vs regression" },
      { label: "Build & Deploy (post-merge release)", href: "/build-deploy?workflow=deploy.yml", reason: "Merged SHA enters release pipeline" },
    ],
  },
  {
    key: "CI_TRIAGE",
    order: 2,
    name: "CI Test Triage",
    shortName: "CI Triage",
    href: "/ci",
    actionType: "status_change",
    categoryMatch: ["CI_TRIAGE", "CI:flaky", "CI:regression"],
    icon: GitBranch,
    accent: "bg-blue-600",
    itilRole: "Validation & Testing Gate · Flaky Test Isolation",
    summary: "Separates transient test flakes (network timeouts, async timing) from real code regressions using run history and Dual-LLM analysis.",
    itOpsReality:
      "When CI fails inside shared merge queues or trunk-based pipelines, every queued PR stalls or triggers expensive bisection. Engineers waste deep-work hours re-running jobs or investigating intermittent noise instead of shipping features.",
    benchmarks: [
      { stat: "~15% (1 in 7)", detail: "Test suites exhibit flakiness; up to 84% of pass-to-fail transitions come from flakes rather than real regressions (~1.5% of runs).", source: "Google Testing" },
      { stat: "21% of Failures", detail: "Flaky tests accounted for 21% of master branch build failures, costing ~150,000 developer hours annually before systematic quarantine.", source: "Atlassian Engineering" },
      { stat: "2-Week SLA", detail: "Async calls and race conditions dominate flaky tests, driving teams to enforce quarantine & auto-triage SLAs.", source: "Microsoft Engineering" },
    ],
    nexagentBenefit: [
      "Combines PostgreSQL flaky run history (`TestRunHistory`) with Dual-LLM log diagnosis before scoring risk in CCEP.",
      "Auto-retries low-risk transient flakes so merge queues keep moving, while immediately blocking & alerting on genuine regressions.",
      "Links regressions back to MergeGate PR inspection or opens staging/production alerts when systemic runners fail.",
    ],
    upstream: [
      { label: "MergeGate PR Checks", href: "/mergegate" },
    ],
    downstream: [
      { label: "Build & Deploy (after transient recovery)", href: "/build-deploy", reason: "Green CI unlocks build/release validation" },
      { label: "MergeGate (block PR on regression)", href: "/mergegate", reason: "Stop unsafe code before main" },
      { label: "Incident Response (shared infra failure)", href: "/incidents", reason: "Escalate systemic runner or registry outage" },
    ],
  },
  {
    key: "BUILD_DEPLOY",
    order: 3,
    name: "Build & Deploy Triage",
    shortName: "Build & Deploy",
    href: "/build-deploy",
    actionType: "prod_deploy",
    categoryMatch: ["BUILD_DEPLOY", "BUILD:transient", "BUILD:config", "BUILD:code"],
    icon: Rocket,
    accent: "bg-sky-600",
    itilRole: "Release & Deployment Management · DORA Delivery Stability",
    summary: "Classifies failing builds and deployments across transient infra errors vs missing config, dependency drift, or production release breaks.",
    itOpsReality:
      "Production delivery sits between throughput (shipping fast) and stability (not breaking customers). Transient registry or DNS blips need safe retries, whereas bad environment config or migration errors in production must immediately freeze rollout and alert SRE.",
    benchmarks: [
      { stat: "5 DORA Metrics", detail: "Deployment Frequency, Lead Time, Change Failure Rate, Failed Deployment Recovery Time, and Rework Rate measure delivery health.", source: "DORA" },
      { stat: "Rework Control", detail: "Higher deployment frequency only improves software delivery performance when Change Failure Rate stays tightly gated.", source: "DORA State of DevOps" },
    ],
    nexagentBenefit: [
      "Differentiates staging/transient infra timeouts (safe retry) from production configuration/code breaks (higher reversibility penalty in CCEP).",
      "Automatically escalates failed production rollouts into Incident Response pre-filled with failing workflow, environment, and error classification.",
    ],
    upstream: [
      { label: "MergeGate Approved PRs", href: "/mergegate" },
      { label: "CI Test Triage", href: "/ci" },
    ],
    downstream: [
      { label: "Incident Response (failed prod deploy)", href: "/incidents", reason: "Trigger P0/P1 incident workflow with build logs" },
    ],
  },
  {
    key: "INCIDENT_RESPONSE",
    order: 4,
    name: "Incident Response",
    shortName: "Incidents",
    href: "/incidents",
    actionType: "prod_deploy",
    categoryMatch: ["INCIDENT_RESPONSE", "P0", "P1", "P2", "P3"],
    icon: AlertTriangle,
    accent: "bg-amber-600",
    itilRole: "ITIL 4 Incident & Problem Management · P0–P3 SRE Response",
    summary: "Correlates runtime alerts against 90-day outage history, classifies P0–P3 Impact × Urgency, synthesizes Incident Commander plans, and routes PagerDuty/Slack.",
    itOpsReality:
      "Enterprise applications emit thousands of monitoring alerts across cloud providers, databases, and microservices. Without deduplication and release correlation, SREs drown in alert storms during active outages while SLA breach clocks count down.",
    benchmarks: [
      { stat: "Up to 91%", detail: "Alert noise reduction reported when ML correlation groups duplicate signals before paging engineers.", source: "Forrester TEI (PagerDuty)" },
      { stat: "59% Less Downtime", detail: "Reduction in monthly downtime alongside 249% 3-year ROI and <12 month payback with automated incident routing.", source: "Forrester TEI (PagerDuty)" },
      { stat: "$300k–$500k+/hr", detail: "Typical cost of major enterprise production outages, making rapid P0–P3 routing & release correlation critical.", source: "Industry Benchmarks" },
    ],
    nexagentBenefit: [
      "Connects alerts to Alert Correlation clustering, P1–P4 SLA countdown tracking, and Dual-LLM root-cause synthesis.",
      "Auto-summarizes minor staging noise while deterministically paging SRE on-call for P0/P1 production outages.",
      "Hands off resolved incidents to Ticket Triage as Problem/RCA tracking records and closes the loop into KB Self-Learning.",
    ],
    upstream: [
      { label: "Build & Deploy failures", href: "/build-deploy" },
      { label: "Cloud Status & Sentry alerts", href: "/correlation" },
      { label: "Escalated P1/Infra Tickets", href: "/triage" },
    ],
    downstream: [
      { label: "Ticket Triage (Post-Incident RCA)", href: "/triage", reason: "Track permanent corrective actions in Jira/ITSM" },
      { label: "KB Self-Learning Loop", href: "/knowledge-base", reason: "Promote verified fix into vector runbooks" },
    ],
  },
  {
    key: "TICKET_TRIAGE",
    order: 5,
    name: "Ticket Triage & Endpoint Auto-Fix",
    shortName: "Ticket Triage",
    href: "/triage",
    actionType: "jira_comment",
    categoryMatch: ["IT_SUPPORT", "INFRASTRUCTURE", "BILLING", "SECURITY", "GENERAL", "TICKET_TRIAGE"],
    icon: Ticket,
    accent: "bg-emerald-600",
    itilRole: "ITIL 4 Service Desk & Request Fulfillment · Closed-Loop KM",
    summary: "Classifies IT & engineering tickets, retrieves ChromaDB KB runbooks, executes bounded endpoint fixes (e.g. DNS/VPN diagnostics), or escalates high-risk finance/security cases.",
    itOpsReality:
      "Service desks absorb huge volumes of repetitive Tier-1 issues alongside nuanced billing, access, and infrastructure escalations. Surface-level bots often hit high 'deflection' without fixing root causes—leaving complex issues unresolved (the 'Watermelon SLA' effect).",
    benchmarks: [
      { stat: "30%–60% Deflection", detail: "AI + KB workflows deflect 30%–60% of routine Tier-0/Tier-1 volume while cutting manual handling time by 30%–50%.", source: "ServiceNow / Gartner ITSM" },
      { stat: "75%–85%+ FCR", detail: "First Contact Resolution improves from 65%–75% manual averages when runbooks are retrieved inline during triage.", source: "ITSM Benchmarks" },
      { stat: "$22+ → <$2 CpT", detail: "Automated resolution drops Cost per Ticket from $22–$25+ Tier-1 agent handling to under $2, lifting SLA compliance to 90%–98%+.", source: "Zendesk / Industry Data" },
      { stat: "13% → 80% Time", detail: "13% of unresolved complex escalations can still drive 80% of lost engineering time without structured escalation & KB learning.", source: "Enterprise ITSM Studies" },
    ],
    nexagentBenefit: [
      "CCEP blocks high-risk billing/security changes from auto-execution while safely automating verified Tier-1 fixes (comments, workstation diagnostics).",
      "Quality-gated KB Self-Learning converts approved resolutions into future vector matches (SECI model), eliminating recurring tickets.",
      "Escalates systemic infrastructure/security tickets directly into Incident Response.",
    ],
    upstream: [
      { label: "Service Desk / Mozilla Bugzilla", href: "/triage" },
      { label: "Post-Incident RCA from Incidents", href: "/incidents" },
    ],
    downstream: [
      { label: "Incident Response (P1/Infra Escalation)", href: "/incidents", reason: "Escalate multi-user outages to SRE" },
      { label: "Knowledge Base & CCEP Drift", href: "/knowledge-base", reason: "Continuous learning from human overrides" },
    ],
  },
];

export default function WorkflowsValueStreamPage() {
  const [selectedKey, setSelectedKey] = useState<WorkflowKey>("MERGEGATE");
  const [runs, setRuns] = useState<PipelineRunSummary[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [liveFeed, setLiveFeed] = useState<LiveFeedResponse | null>(null);
  const [feedLoading, setFeedLoading] = useState(false);

  useEffect(() => {
    Promise.all([
      api.pipelines.list(undefined, 100).catch(() => []),
      api.settings.get().catch(() => null),
    ]).then(([r, s]) => {
      setRuns(r);
      setSettings(s);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    setFeedLoading(true);
    api.pipelines
      .liveFeed(selectedKey)
      .then((res) => {
        if (!cancelled) setLiveFeed(res);
      })
      .catch(() => {
        if (!cancelled) setLiveFeed(null);
      })
      .finally(() => {
        if (!cancelled) setFeedLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedKey]);

  const activeStage = WORKFLOW_STAGES.find((s) => s.key === selectedKey) ?? WORKFLOW_STAGES[0];
  const stageRuns = runs.filter((r) => r.type === activeStage.key);
  const stageAuto = stageRuns.filter((r) => r.decision === "AUTO_RESOLVE").length;
  const scoredRuns = stageRuns.filter((r): r is PipelineRunSummary & { ccepScore: number } => typeof r.ccepScore === "number");
  const stageAvgScore = scoredRuns.length
    ? (scoredRuns.reduce((s, r) => s + r.ccepScore, 0) / scoredRuns.length).toFixed(3)
    : "—";
  const StageIcon = activeStage.icon;

  return (
    <div className="space-y-6 w-full">
      {/* Header Banner */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-blue-700 font-semibold">
            <Network size={14} />
            <span>Connected DevSecOps + ITIL 4 Value Stream</span>
          </div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">
            How the 5 Workflows Interconnect Across Software &amp; IT Operations
          </h1>
          <p className="text-sm text-slate-600 max-w-3xl leading-relaxed">
            Code changes flow left-to-right from Pull Requests through CI, Deployment, Incident Response, and Service Desk Triage — while human overrides and post-incident resolutions feed right-to-left into CCEP policy calibration and the Knowledge Base.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Badge variant="outline" className="font-mono text-xs">
            CCEP Gate: &lt; {(settings?.ccepThreshold ?? 0.32).toFixed(2)}
          </Badge>
          <Link
            href={activeStage.href}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors"
          >
            Open {activeStage.shortName}
            <ArrowRight size={13} />
          </Link>
        </div>
      </div>

      {/* Interactive 5-Stage Value Stream Chain */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-slate-800">
            Select a workflow stage to inspect live operational feeds, industry benchmarks, and downstream handoffs
          </span>
          <span className="font-mono text-[11px] text-slate-500">
            {runs.length} recent pipeline runs across workspace
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5">
          {WORKFLOW_STAGES.map((stage) => {
            const Icon = stage.icon;
            const list = runs.filter((r) => r.type === stage.key);
            const auto = list.filter((r) => r.decision === "AUTO_RESOLVE").length;
            const selected = stage.key === selectedKey;
            return (
              <button
                key={stage.key}
                type="button"
                onClick={() => setSelectedKey(stage.key)}
                className={`rounded-xl p-3.5 text-left border transition-all cursor-pointer relative ${
                  selected
                    ? "border-slate-900 bg-slate-900 text-white shadow-sm"
                    : "border-slate-200 bg-slate-50/70 hover:bg-white hover:border-slate-300 text-slate-900"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span
                    className={`w-7 h-7 rounded-lg flex items-center justify-center text-white ${
                      selected ? "bg-blue-600" : stage.accent
                    }`}
                  >
                    <Icon size={14} />
                  </span>
                  <span className={`font-mono text-[10px] font-semibold ${selected ? "text-slate-300" : "text-slate-500"}`}>
                    STAGE 0{stage.order}
                  </span>
                </div>
                <p className="text-xs font-bold leading-snug">{stage.shortName}</p>
                <p className={`text-[11px] mt-1 font-mono ${selected ? "text-slate-300" : "text-slate-500"}`}>
                  {list.length} runs · {auto} auto
                </p>
              </button>
            );
          })}
        </div>

        {/* Continuous Learning Loop Bar */}
        <div className="rounded-lg border border-blue-200 bg-blue-50/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-blue-950">
            <BookOpen size={14} className="text-blue-600 shrink-0" />
            <span>
              <strong>Closed-Loop Backbone:</strong> Every escalated decision approved by an engineer updates{" "}
              <Link href="/weight-drift" className="underline font-medium">CCEP Weight Drift</Link>{" "}
              and qualifies for quality-gated ingestion into{" "}
              <Link href="/knowledge-base" className="underline font-medium">Knowledge Base</Link>.
            </span>
          </div>
          <Link href="/ccep" className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline">
            <ShieldCheck size={13} /> Inspect CCEP Math →
          </Link>
        </div>
      </div>

      {/* Selected Workflow Deep-Dive */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left 7 cols: IT Operations, Benchmarks & NexAgent Benefits */}
        <div className="lg:col-span-7 space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className={`w-10 h-10 rounded-xl ${activeStage.accent} text-white flex items-center justify-center`}>
                  <StageIcon size={18} />
                </div>
                <div>
                  <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500">
                    {activeStage.itilRole}
                  </span>
                  <h2 className="text-lg font-bold text-slate-900">{activeStage.name}</h2>
                </div>
              </div>
              <Link
                href={activeStage.href}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-800"
              >
                Run Pipeline
                <ArrowRight size={12} />
              </Link>
            </div>

            <p className="text-sm text-slate-700 leading-relaxed">{activeStage.summary}</p>

            {/* Live Workspace Stats for Selected Stage */}
            <div className="grid grid-cols-3 gap-3 pt-2 border-t border-slate-100">
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                <span className="text-[11px] text-slate-500 block">Stage Evaluations</span>
                <span className="text-lg font-bold text-slate-900 tabular-nums">{stageRuns.length}</span>
              </div>
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                <span className="text-[11px] text-slate-500 block">Auto-Resolved</span>
                <span className="text-lg font-bold text-emerald-700 tabular-nums">{stageAuto}</span>
              </div>
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                <span className="text-[11px] text-slate-500 block">Avg CCEP Risk</span>
                <span className="text-lg font-bold font-mono text-slate-900 tabular-nums">{stageAvgScore}</span>
              </div>
            </div>

            {/* How It Operates */}
            <div className="space-y-1.5 pt-2">
              <h3 className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-500">
                How It Operates in IT Services &amp; Software Teams
              </h3>
              <p className="text-xs text-slate-700 leading-relaxed">{activeStage.itOpsReality}</p>
            </div>

            {/* Industry Benchmarks */}
            <div className="space-y-2 pt-2">
              <h3 className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-500">
                Industry Research &amp; Operational Benchmarks
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {activeStage.benchmarks.map((b) => (
                  <div key={b.stat + b.source} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-slate-900">{b.stat}</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600">
                        {b.source}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">{b.detail}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* How NexAgent Helps */}
            <div className="space-y-2 pt-2">
              <div className="flex items-center gap-1.5 text-xs font-mono font-semibold uppercase tracking-wider text-blue-700">
                <Sparkles size={13} />
                <span>How NexAgent + CCEP Improves This Workflow</span>
              </div>
              <ul className="space-y-1.5">
                {activeStage.nexagentBenefit.map((point) => (
                  <li key={point} className="text-xs text-slate-700 flex items-start gap-2 leading-relaxed">
                    <span className="w-1.5 h-1.5 rounded-full bg-blue-600 mt-1.5 shrink-0" />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        {/* Right 5 cols: Interconnectivity + Live Public Feed Snapshot */}
        <div className="lg:col-span-5 space-y-5">
          {/* Interconnectivity Handoffs */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h3 className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-500">
              Workflow Interconnectivity &amp; Handoffs
            </h3>

            <div className="space-y-2">
              <p className="text-[11px] font-semibold text-slate-700">Upstream Triggers</p>
              <div className="flex flex-wrap gap-1.5">
                {activeStage.upstream.map((u) => (
                  <Link
                    key={u.label}
                    href={u.href}
                    className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-800 font-medium transition-colors"
                  >
                    {u.label}
                  </Link>
                ))}
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-100">
              <p className="text-[11px] font-semibold text-slate-700">Downstream Connected Handoffs</p>
              <div className="space-y-2">
                {activeStage.downstream.map((d) => (
                  <Link
                    key={d.label}
                    href={d.href}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 hover:border-blue-400 hover:bg-blue-50/40 p-2.5 transition-colors"
                  >
                    <div>
                      <p className="text-xs font-semibold text-slate-900">{d.label}</p>
                      <p className="text-[11px] text-slate-500">{d.reason}</p>
                    </div>
                    <ArrowRight size={13} className="text-slate-400 shrink-0" />
                  </Link>
                ))}
              </div>
            </div>
          </div>

          {/* Live Public API Data Snapshot */}
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-950">
                <Radio size={14} className="text-indigo-600" />
                <span>Live Public Feed Sample</span>
              </div>
              {liveFeed && (
                <span
                  className={`px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase ${
                    liveFeed.source === "live_api"
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-amber-100 text-amber-900"
                  }`}
                >
                  {liveFeed.source === "live_api" ? "Live API" : "Cached Dataset"}
                </span>
              )}
            </div>

            <p className="text-[11px] text-indigo-900">
              {feedLoading
                ? "Fetching live external records..."
                : liveFeed?.provider ?? "External public feed ready on workflow page."}
            </p>

            {feedLoading ? (
              <div className="flex items-center gap-2 text-xs text-indigo-700 py-4">
                <RefreshCw size={13} className="animate-spin" />
                <span>Contacting public endpoint...</span>
              </div>
            ) : liveFeed && liveFeed.items.length > 0 ? (
              <div className="space-y-2">
                {liveFeed.items.slice(0, 3).map((item, idx) => {
                  const headline = String(
                    item.title ?? item.errorLogs ?? item.errorMessage ?? item.workflow ?? "Live Item"
                  );
                  const url = typeof item.htmlUrl === "string" ? item.htmlUrl : undefined;
                  return (
                    <div key={idx} className="rounded-lg bg-white border border-indigo-200/80 p-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900 line-clamp-1">{headline}</span>
                        {url && (
                          <a href={url} target="_blank" rel="noreferrer" className="text-slate-400 hover:text-indigo-600 shrink-0">
                            <ExternalLink size={11} />
                          </a>
                        )}
                      </div>
                      <span className="text-[10px] font-mono text-slate-500 block mt-0.5 truncate">
                        {String(item.key ?? item.alertId ?? item.runId ?? item.buildId ?? `PR #${String(item.prNumber ?? idx + 1)}`)}
                        {typeof item.sourceLabel === "string" ? ` · ${item.sourceLabel}` : ""}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-600">No items returned for default feed right now.</p>
            )}

            <Link
              href={activeStage.href}
              className="inline-flex items-center justify-center gap-1.5 w-full h-9 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors"
            >
              Evaluate Live Data in {activeStage.shortName}
              <ArrowRight size={13} />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
