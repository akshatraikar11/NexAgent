"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { api, type Decision, type Category, type ShadowAgreementSummary } from "@/lib/api";
import { BarChart3, Activity } from "lucide-react";
import {
  PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, Tooltip,
  ResponsiveContainer,
} from "recharts";

const COLORS = ["#1a73e8", "#d97706", "#059669", "#dc2626"];

const TOOLTIP_STYLE = {
  background: "rgba(255,255,255,0.95)",
  border: "1px solid rgba(99,102,241,0.15)",
  borderRadius: "12px",
  boxShadow: "0 4px 16px rgba(91,78,250,0.10)",
  fontSize: 12,
  backdropFilter: "blur(8px)",
};

function timeAgo(date: string) {
  const seconds = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export default function DashboardPage() {
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [shadowAgreement, setShadowAgreement] = useState<ShadowAgreementSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    Promise.all([
      api.decisions.list().catch(() => []),
      api.categories.list().catch(() => []),
      api.analytics.shadowAgreement().catch(() => null),
    ]).then(([d, c, sa]) => {
      setDecisions(d as Decision[]);
      setCategories(c as Category[]);
      setShadowAgreement(sa as ShadowAgreementSummary | null);
    }).catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  // Decision outcome breakdown (count verification failures in escalated totals & track slice)
  const autoResolved = decisions.filter((d) => d.decision === "AUTO_RESOLVE").length;
  const failedVerif = decisions.filter((d) => d.decision === "AUTO_RESOLVE_FAILED_VERIFICATION").length;
  const escalated = decisions.filter((d) => d.decision === "ESCALATE").length + failedVerif;
  const pending = decisions.filter((d) => d.decision === "PENDING").length;

  const pieData = [
    { name: "Auto Resolved", value: autoResolved },
    { name: "Escalated", value: decisions.filter((d) => d.decision === "ESCALATE").length },
    { name: "Pending", value: pending },
    { name: "Verification Failed", value: failedVerif },
  ].filter((d) => d.value > 0);

  // Category override rates
  const catBarData = categories.map((c) => ({
    name: c.name.length > 14 ? c.name.slice(0, 14) + "…" : c.name,
    overrideRate: c.totalDecisions > 0
      ? Number(((c.overrideCount / c.totalDecisions) * 100).toFixed(1))
      : 0,
    total: c.totalDecisions,
  }));

  // CCEP score distribution buckets
  const buckets: Record<string, number> = { "0.0–0.2": 0, "0.2–0.4": 0, "0.4–0.6": 0, "0.6–0.8": 0, "0.8–1.0": 0 };
  decisions.forEach((d) => {
    if (d.ccepScore < 0.2) buckets["0.0–0.2"]++;
    else if (d.ccepScore < 0.4) buckets["0.2–0.4"]++;
    else if (d.ccepScore < 0.6) buckets["0.4–0.6"]++;
    else if (d.ccepScore < 0.8) buckets["0.6–0.8"]++;
    else buckets["0.8–1.0"]++;
  });
  const scoreDistData = Object.entries(buckets).map(([range, count]) => ({ range, count }));

  // Recent 10 decisions for activity stream
  const recent = [...decisions].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  ).slice(0, 10);

  return (
    <AppShell>
      <div className="space-y-6 w-full">
        {error && <p className="text-destructive text-sm animate-fade-in">{error}</p>}

        {/* Metric strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 stagger-in">
          {[
            { label: "Total Decisions", value: decisions.length, color: "text-slate-900" },
            { label: "Auto Resolved", value: autoResolved, color: "text-emerald-700" },
            { label: "Escalated", value: escalated, color: "text-amber-700" },
            { label: "Categories", value: categories.length, color: "text-blue-700" },
            {
              label: "Shadow Agreement",
              value: shadowAgreement?.hasData && shadowAgreement.agreementRate !== null
                ? `${shadowAgreement.agreementRate}%`
                : "No data yet",
              sub: shadowAgreement?.hasData ? `${shadowAgreement.totalShadowDecisions} shadow runs` : "Pending shadow run",
              color: "text-blue-700",
            },
          ].map((m) => (
            <Card key={m.label} className="light-card-elevated">
              <CardContent className="pt-2">
                <p className={`text-2xl font-bold tabular-nums ${m.color}`}>{loading ? "…" : m.value}</p>
                <p className="text-xs text-slate-600 mt-1">{m.label}</p>
                {m.sub && <p className="text-[10px] text-slate-600">{m.sub}</p>}
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Shadow Mode Telemetry Card */}
        <Card className="light-card border-blue-200 bg-blue-50/40">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <div>
              <CardTitle className="text-base flex items-center gap-2">
                <span>Shadow Mode Telemetry</span>
                <Badge variant="outline" className="text-blue-700 border-blue-200 bg-white text-xs">
                  {shadowAgreement?.hasData ? "Active" : "Awaiting Data"}
                </Badge>
              </CardTitle>
              <p className="text-xs text-slate-600 mt-1">
                Evaluates counterfactual CCEP recommendations vs human outcomes with zero external side effects.
              </p>
            </div>
            <div className="text-right">
              <span className="text-2xl font-bold text-blue-700 tabular-nums">
                {shadowAgreement?.hasData && shadowAgreement.agreementRate !== null
                  ? `${shadowAgreement.agreementRate}%`
                  : "—"}
              </span>
              <p className="text-[11px] text-slate-600">Historical Agreement</p>
            </div>
          </CardHeader>
          <CardContent>
            {shadowAgreement?.hasData ? (
              <div className="flex flex-wrap gap-6 text-xs text-slate-600 pt-1">
                <div>Total Shadow Decisions: <span className="font-semibold text-slate-900 tabular-nums">{shadowAgreement.totalShadowDecisions}</span></div>
                <div>Human Agreement Count: <span className="font-semibold text-slate-900 tabular-nums">{shadowAgreement.agreedCount}</span></div>
                <div>Status: <span className="text-emerald-700 font-semibold">Live Telemetry Active</span></div>
              </div>
            ) : (
              <p className="text-xs text-slate-600 italic">
                No shadow mode decisions recorded yet. Run a pipeline in shadow mode (EXECUTION_MODE=shadow) to record side-effect-free evaluation telemetry.
              </p>
            )}
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 stagger-in">
          {/* Decision outcome pie */}
          <Card>
            <CardHeader><CardTitle>Decision Outcomes</CardTitle></CardHeader>
            <CardContent>
              {pieData.length === 0 ? (
                <div className="text-center py-10 space-y-2">
                  <div className="size-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto">
                    <BarChart3 size={18} className="text-slate-600" />
                  </div>
                  <p className="text-sm text-muted-foreground">No decisions yet</p>
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={220}>
                  <PieChart>
                    <Pie data={pieData} cx="50%" cy="50%" outerRadius={80} innerRadius={35}
                      dataKey="value" label={({ name, percent }: { name?: string; percent?: number }) =>
                        `${name ?? ""} ${((percent ?? 0) * 100).toFixed(0)}%`}
                      stroke="rgba(255,255,255,0.6)" strokeWidth={2}>
                      {pieData.map((_, i) => (
                        <Cell key={i} fill={COLORS[i % COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                  </PieChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>

          {/* CCEP score distribution */}
          <Card>
            <CardHeader><CardTitle>CCEP Score Distribution</CardTitle></CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={scoreDistData}>
                  <XAxis dataKey="range" tick={{ fontSize: 11, fill: "#8b93b3" }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: "#8b93b3" }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: "rgba(26,115,232,0.04)" }} />
                  <Bar dataKey="count" fill="#1a73e8" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>

          {/* Category override rates */}
          <Card>
            <CardHeader><CardTitle>Category Override Rates (%)</CardTitle></CardHeader>
            <CardContent>
              {catBarData.length === 0 ? (
                <div className="text-center py-10 space-y-2">
                  <div className="w-10 h-10 rounded-xl bg-amber-50 flex items-center justify-center mx-auto">
                    <BarChart3 size={18} className="text-amber-600" />
                  </div>
                  <p className="text-sm text-muted-foreground">No categories yet</p>
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={catBarData} layout="vertical">
                    <XAxis type="number" domain={[0, 100]} tick={{ fontSize: 11, fill: "#8b93b3" }} unit="%" axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="name" width={100} tick={{ fontSize: 11, fill: "#8b93b3" }} axisLine={false} tickLine={false} />
                    <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: "rgba(26,115,232,0.04)" }} />
                    <Bar dataKey="overrideRate" fill="#d97706" radius={[0, 6, 6, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>

          {/* Live pipeline activity stream */}
          <Card>
            <CardHeader><CardTitle>Recent Pipeline Activity</CardTitle></CardHeader>
            <CardContent>
              {loading ? (
                <div className="space-y-2">
                  {[1,2,3].map((i) => <div key={i} className="h-10 rounded-lg shimmer" />)}
                </div>
              ) : recent.length === 0 ? (
                <div className="text-center py-10 space-y-2">
                  <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center mx-auto">
                    <Activity size={18} className="text-slate-600" />
                  </div>
                  <p className="text-sm text-muted-foreground">No activity yet</p>
                </div>
              ) : (
                <div className="space-y-0 max-h-56 overflow-y-auto pr-1">
                  {recent.map((d) => (
                    <div key={d.id} className="flex items-center justify-between py-2 border-b border-border/20 last:border-0 timeline-dot hover:bg-accent/20 rounded-lg transition-colors duration-200 px-1">
                      <div className="min-w-0">
                        <p className="text-xs font-mono text-foreground font-medium truncate">{d.id.slice(0, 16)}…</p>
                        <p className="text-[11px] text-muted-foreground">{timeAgo(d.createdAt)}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 ml-2">
                        <span className="text-xs text-muted-foreground tabular-nums">{d.ccepScore.toFixed(3)}</span>
                        <Badge
                          variant={
                            d.decision === "AUTO_RESOLVE"
                              ? "success"
                              : d.decision === "AUTO_RESOLVE_FAILED_VERIFICATION"
                                ? "destructive"
                                : d.decision === "ESCALATE"
                                  ? "warning"
                                  : "outline"
                          }
                        >
                          {d.decision}
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
