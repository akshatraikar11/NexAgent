"use client";

import { Fragment, useEffect, useState, useCallback } from "react";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type AuditLog } from "@/lib/api";
import { Search, ChevronDown, ChevronRight, RefreshCw } from "lucide-react";

const ENTITY_TYPES = ["All", "Decision", "Ticket", "Settings", "KBEntry"];

export default function AuditPage() {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [entityFilter, setEntityFilter] = useState("All");
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    api.audit.list()
      .then((data) => setLogs(Array.isArray(data) ? data : []))
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  const safeLogs = Array.isArray(logs) ? logs : [];
  const filtered = safeLogs.filter((l) => {
    const matchEntity = entityFilter === "All" || l.entityType === entityFilter;
    const matchSearch = !search ||
      l.action.toLowerCase().includes(search.toLowerCase()) ||
      l.entityType.toLowerCase().includes(search.toLowerCase()) ||
      l.entityId.toLowerCase().includes(search.toLowerCase()) ||
      (l.actor?.email ?? "").toLowerCase().includes(search.toLowerCase());
    return matchEntity && matchSearch;
  });

  const actionColor: Record<string, string> = {
    HUMAN_OVERRIDE: "warning",
    PIPELINE_RUN: "default",
    SETTINGS_UPDATE: "secondary",
    KB_INGEST: "success",
    KB_MANUAL_ENTRY: "success",
  };

  return (
      <div className="space-y-6 w-full">
        {error && <p className="text-destructive text-sm">{error}</p>}

        {/* Filters */}
        <Card>
          <CardContent className="pt-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
            <div className="relative flex-1">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-8" placeholder="Search by action, entity, actor…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="flex gap-1.5 flex-wrap items-center">
              {ENTITY_TYPES.map((t) => (
                <button key={t} onClick={() => setEntityFilter(t)}
                  className={`px-3 py-1 rounded-full text-xs border transition-colors cursor-pointer ${entityFilter === t ? "bg-slate-900 border-slate-900 text-white font-medium" : "border-border text-muted-foreground hover:border-slate-300"}`}>
                  {t}
                </button>
              ))}
              <Button variant="outline" size="sm" onClick={load} className="ml-1">
                <RefreshCw size={12} className="mr-1.5" />Refresh
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Table */}
        <Card>
          <CardHeader>
            <CardTitle>Audit Log <span className="text-muted-foreground font-normal text-sm">({filtered.length} entries)</span></CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {loading ? (
              <p className="p-6 text-sm text-muted-foreground">Loading…</p>
            ) : filtered.length === 0 ? (
              <p className="p-6 text-sm text-muted-foreground text-center">No audit logs found.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border/50">
                      <th className="text-left px-4 py-2.5 text-xs text-muted-foreground font-medium w-6"></th>
                      <th className="text-left px-4 py-2.5 text-xs text-muted-foreground font-medium">Timestamp</th>
                      <th className="text-left px-4 py-2.5 text-xs text-muted-foreground font-medium">Action</th>
                      <th className="text-left px-4 py-2.5 text-xs text-muted-foreground font-medium">Entity</th>
                      <th className="text-left px-4 py-2.5 text-xs text-muted-foreground font-medium">Actor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((log) => (
                      <Fragment key={log.id}>
                        <tr
                          onClick={() => setExpanded(expanded === log.id ? null : log.id)}
                          className="border-b border-border/30 hover:bg-accent/30 cursor-pointer transition-colors">
                          <td className="px-4 py-2.5 text-muted-foreground">
                            {expanded === log.id ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-muted-foreground whitespace-nowrap">
                            {new Date(log.timestamp).toLocaleString()}
                          </td>
                          <td className="px-4 py-2.5">
                            <Badge variant={(actionColor[log.action] ?? "outline") as "warning" | "default" | "secondary" | "success" | "outline" | "destructive"}>
                              {log.action}
                            </Badge>
                          </td>
                          <td className="px-4 py-2.5">
                            <span className="text-xs font-medium text-slate-800">{log.entityType}</span>
                            <span className="text-xs text-muted-foreground ml-1.5 font-mono">{log.entityId.slice(0, 10)}…</span>
                          </td>
                          <td className="px-4 py-2.5 text-xs text-muted-foreground">
                            {log.actor?.email ?? "System"}
                          </td>
                        </tr>
                        {expanded === log.id && (
                          <tr className="bg-slate-50/80 border-b border-border/30">
                            <td colSpan={5} className="px-4 py-3">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                  <p className="text-[11px] font-mono font-semibold uppercase tracking-wider text-slate-500 mb-1.5">Before</p>
                                  <pre className="text-xs font-mono bg-white border border-slate-200 rounded-lg p-2.5 overflow-x-auto max-h-40 text-slate-700">
                                    {log.before ? JSON.stringify(log.before, null, 2) : "null"}
                                  </pre>
                                </div>
                                <div>
                                  <p className="text-[11px] font-mono font-semibold uppercase tracking-wider text-slate-500 mb-1.5">After</p>
                                  <pre className="text-xs font-mono bg-white border border-slate-200 rounded-lg p-2.5 overflow-x-auto max-h-40 text-slate-800">
                                    {log.after ? JSON.stringify(log.after, null, 2) : "null"}
                                  </pre>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
  );
}
