import {
  Home,
  LayoutDashboard,
  Ticket,
  AlertTriangle,
  GitBranch,
  Rocket,
  GitMerge,
  BookOpen,
  Brain,
  CheckCircle2,
  Clock,
  Link2,
  LineChart,
  ScrollText,
  Settings,
  BarChart3,
  Sliders,
  Network,
  Store,
  type LucideIcon,
} from "lucide-react";

export interface NexAgentCommand {
  label: string;
  href: string;
  category: "Overview" | "Pipelines" | "AI Intelligence" | "Platform Ops";
  icon: LucideIcon;
  desc: string;
  keywords?: string[];
}

export const NEXAGENT_COMMANDS: NexAgentCommand[] = [
  // Overview
  { label: "Operations Overview", href: "/", category: "Overview", icon: Home, desc: "Executive mesh health, CCEP gates & live search", keywords: ["home", "summary"] },
  { label: "Operations Dashboard", href: "/dashboard", category: "Overview", icon: LayoutDashboard, desc: "Decision breakdown, category overrides & drift", keywords: ["metrics", "kpi"] },
  { label: "Value Stream Interconnectivity", href: "/workflows", category: "Overview", icon: Network, desc: "How all 5 DevSecOps & ITIL workflows connect + live benchmarks", keywords: ["value stream", "map", "dora", "benchmarks", "interconnectivity"] },
  { label: "Live Customer App (ShopPulse MCP)", href: "/customer-site", category: "Overview", icon: Store, desc: "Break & repair the live customer website via MCP & API", keywords: ["customer", "shoppulse", "sandbox", "mcp", "live", "simulation"] },

  // Pipelines
  { label: "Ticket Triage & Host Fix", href: "/triage", category: "Pipelines", icon: Ticket, desc: "Jira Cloud triage & workstation DNS remediation", keywords: ["jira", "vpn", "dns", "windows"] },
  { label: "Live Incidents Response", href: "/incidents", category: "Pipelines", icon: AlertTriangle, desc: "Sentry outages, P0–P3 severity, Slack & PagerDuty", keywords: ["sentry", "pagerduty", "outage"] },
  { label: "CI Test Triage", href: "/ci", category: "Pipelines", icon: GitBranch, desc: "Flaky vs regression analysis on GitHub Actions", keywords: ["github", "flaky", "tests"] },
  { label: "Build / Deploy Triage", href: "/build-deploy", category: "Pipelines", icon: Rocket, desc: "Docker infra timeout vs configuration error triage", keywords: ["docker", "deploy", "release"] },
  { label: "MergeGate PR Review", href: "/mergegate", category: "Pipelines", icon: GitMerge, desc: "Risk-gated GitHub PR verification & auto-merge", keywords: ["pr", "pull request", "merge"] },

  // AI Intelligence
  { label: "Approvals & Overrides", href: "/approvals", category: "AI Intelligence", icon: CheckCircle2, desc: "Review escalated decisions & override feedback loop", keywords: ["human", "escalate", "approve"] },
  { label: "Knowledge Base", href: "/knowledge-base", category: "AI Intelligence", icon: BookOpen, desc: "Search & manage ChromaDB vector runbooks", keywords: ["kb", "rag", "chroma", "runbook"] },
  { label: "KM Analytics (SECI)", href: "/knowledge-analytics", category: "AI Intelligence", icon: Brain, desc: "Tacit-to-explicit knowledge spiral telemetry", keywords: ["seci", "learning"] },
  { label: "SLA Guard", href: "/sla", category: "AI Intelligence", icon: Clock, desc: "Live P1–P4 SLA countdowns & breach prevention", keywords: ["timer", "policy"] },
  { label: "Alert Correlation", href: "/correlation", category: "AI Intelligence", icon: Link2, desc: "Root-cause alert clustering & noise reduction", keywords: ["cluster", "group"] },
  { label: "Pipeline Telemetry", href: "/analytics", category: "AI Intelligence", icon: LineChart, desc: "Auto-resolution trends, step latencies & CCEP scores", keywords: ["charts", "latency"] },

  // Platform Ops
  { label: "Audit Trail", href: "/audit", category: "Platform Ops", icon: ScrollText, desc: "Immutable action history & compliance records", keywords: ["logs", "compliance"] },
  { label: "Platform Settings & Webhooks", href: "/settings", category: "Platform Ops", icon: Settings, desc: "CCEP weights, threshold, reversibility & webhooks", keywords: ["weights", "webhook", "threshold"] },
  { label: "CCEP Engine Explainability", href: "/ccep", category: "Platform Ops", icon: BarChart3, desc: "4-signal breakdown (w1–w4) & decision trace", keywords: ["formula", "explainability", "scores"] },
  { label: "Model Weight Drift", href: "/weight-drift", category: "Platform Ops", icon: Sliders, desc: "Historical weight drift & policy convergence", keywords: ["drift", "retraining"] },
];
