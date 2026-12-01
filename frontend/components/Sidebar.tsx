"use client";

import { useRef, useLayoutEffect, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard, Home, Ticket, AlertTriangle, BookOpen,
  ClipboardList, ScrollText, Settings, BarChart3, Sliders, LogOut,
  GitBranch, GitMerge, Rocket, Clock, Link2, LineChart, X,
  Brain, Sparkles
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth-context";
import { api, type HealthStatus } from "@/lib/api";

type NavEntry =
  | { href: string; label: string; icon: React.ElementType; separator?: undefined }
  | { separator: string; href?: undefined; label?: undefined; icon?: undefined };

const navEntries: NavEntry[] = [
  { href: "/",              label: "Overview",       icon: Home },
  { href: "/dashboard",     label: "Dashboard",      icon: LayoutDashboard },
  { separator: "Incident Triage" },
  { href: "/triage",        label: "Ticket Triage",  icon: Ticket },
  { href: "/incidents",     label: "Live Incidents", icon: AlertTriangle },
  { href: "/ci",            label: "CI Pipeline",    icon: GitBranch },
  { href: "/build-deploy",  label: "Build & Deploy", icon: Rocket },
  { href: "/mergegate",     label: "MergeGate",      icon: GitMerge },
  { separator: "AI Intelligence" },
  { href: "/knowledge-base",      label: "Knowledge Base",  icon: BookOpen },
  { href: "/knowledge-analytics", label: "KM Analytics",    icon: Brain },
  { href: "/approvals",           label: "Approvals",       icon: ClipboardList },
  { href: "/sla",                 label: "SLA Guard",       icon: Clock },
  { href: "/correlation",         label: "Alert Correlation", icon: Link2 },
  { href: "/analytics",           label: "Telemetry",       icon: LineChart },
  { separator: "Platform Ops" },
  { href: "/audit",               label: "Audit Trail",     icon: ScrollText },
  { href: "/settings",            label: "Settings",        icon: Settings },
  { href: "/ccep",                label: "CCEP Engine",     icon: BarChart3 },
  { href: "/weight-drift",        label: "Model Drift",     icon: Sliders },
  { href: "/onboarding",          label: "Setup Wizard",    icon: Sparkles },
];

// Persistent module-level scroll position across route changes
let savedSidebarScrollTop = 0;

export function Sidebar({ onClose }: { onClose?: () => void }) {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const navRef = useRef<HTMLElement>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [reachable, setReachable] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    const check = () => {
      api.health()
        .then((h) => {
          if (active) {
            setHealth(h);
            setReachable(true);
          }
        })
        .catch(() => {
          if (active) setReachable(false);
        });
    };
    check();
    const id = setInterval(check, 30_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  // Restore scroll position after client route change
  useLayoutEffect(() => {
    if (navRef.current && savedSidebarScrollTop > 0) {
      navRef.current.scrollTop = savedSidebarScrollTop;
    }
  }, [pathname]);

  const handleNavScroll = (e: React.UIEvent<HTMLElement>) => {
    savedSidebarScrollTop = e.currentTarget.scrollTop;
  };

  return (
    <aside className={cn(
      "flex flex-col w-64 sidebar-light shrink-0 z-20 select-none",
      onClose ? "h-full" : "h-screen sticky top-0"
    )}>
      {/* Brand Header */}
      <div className="px-5 py-5 border-b border-slate-200/80 shrink-0">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-slate-900 flex items-center justify-center shadow-sm">
              <span className="text-white font-bold text-xs tracking-wider font-display">NX</span>
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <p className="font-display font-bold text-sm text-slate-900 tracking-tight">NexAgent</p>
                <span className="px-1.5 py-0.2 text-[9px] font-semibold tracking-wider rounded bg-slate-100 text-slate-700 border border-slate-200">
                  AI OPS
                </span>
              </div>
              <p className="text-[10px] text-slate-500 font-mono">CCEP Core v2.4</p>
            </div>
          </div>
          {onClose && (
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 hover:bg-slate-100 transition-colors md:hidden"
            >
              <X size={16} />
            </button>
          )}
        </div>

        {/* Live status indicator from GET /health */}
        {(() => {
          const isUp = reachable && health?.db !== false;
          const isDegraded = reachable && health?.db === false;
          const bgClass = isUp
            ? "bg-emerald-50/80 border-emerald-200/60"
            : isDegraded
              ? "bg-amber-50/80 border-amber-200/60"
              : "bg-slate-100/80 border-slate-200";
          const dotClass = isUp ? "bg-emerald-500 glow-pulse" : isDegraded ? "bg-amber-500" : "bg-rose-500";
          const textClass = isUp ? "text-emerald-800" : isDegraded ? "text-amber-800" : "text-slate-600";
          const label = reachable === null ? "CHECKING..." : isUp ? "ENGINE ONLINE" : isDegraded ? "DB DEGRADED" : "OFFLINE";
          const rightLabel = health ? `v${health.version}` : "—";
          return (
            <div className={`mt-3.5 px-2.5 py-1.5 rounded-lg border flex items-center justify-between ${bgClass}`}>
              <div className="flex items-center gap-2">
                <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
                <span className={`text-[10px] font-mono font-medium ${textClass}`}>{label}</span>
              </div>
              <span className={`text-[10px] font-mono font-semibold ${textClass}`}>{rightLabel}</span>
            </div>
          );
        })()}
      </div>

      {/* Navigation Links */}
      <nav
        ref={navRef}
        onScroll={handleNavScroll}
        className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto overscroll-contain"
      >
        {navEntries.map((item, idx) => {
          if ('separator' in item && item.separator) {
            return (
              <div key={`sep-${idx}`} className="pt-4 pb-1.5 px-2.5 section-separator">
                <p className="text-[9px] font-bold uppercase tracking-[0.15em] text-slate-400">
                  {item.separator}
                </p>
              </div>
            );
          }

          const navItem = item as { href: string; label: string; icon: React.ElementType };
          const active = pathname === navItem.href;
          const Icon = navItem.icon;

          return (
            <Link
              key={navItem.href}
              href={navItem.href}
              scroll={false}
              onClick={onClose}
              className={cn(
                "flex items-center gap-3 px-3 h-9 rounded-xl text-xs font-medium border border-transparent transition-colors duration-150 group",
                active
                  ? "nav-active-bar font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-100/80"
              )}
            >
              <Icon
                size={16}
                className={cn(
                  "transition-colors duration-150 shrink-0",
                  active ? "text-white" : "text-slate-500 group-hover:text-slate-900"
                )}
              />
              <span className="truncate">{navItem.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* User Capsule */}
      {user && (
        <div className="px-4 py-3.5 border-t border-slate-200/80 bg-slate-50/50">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-full bg-slate-900 flex items-center justify-center text-white text-xs font-semibold shrink-0">
                {user.name?.[0]?.toUpperCase() ?? "A"}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-800 truncate">{user.name}</p>
                <p className="text-[10px] text-slate-500 truncate uppercase font-mono">{user.role}</p>
              </div>
            </div>
            <button
              onClick={logout}
              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
              title="Logout"
            >
              <LogOut size={14} />
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
