"use client";

import { useRef, useLayoutEffect, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard, Home, Ticket, AlertTriangle, BookOpen,
  ClipboardList, ScrollText, Settings, BarChart3, Sliders, LogOut,
  GitBranch, GitMerge, Rocket, Clock, Link2, LineChart, X,
  Brain, SlidersHorizontal
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth-context";
import { api, type HealthStatus } from "@/lib/api";
import { BrandLogo } from "@/components/BrandLogo";
import {
  AceternitySidebarProvider,
  AceternitySidebarBody,
  AceternitySidebarLink,
} from "@/components/ui/aceternity-sidebar";

type NavEntry =
  | { href: string; label: string; icon: React.ElementType; separator?: undefined }
  | { separator: string; href?: undefined; label?: undefined; icon?: undefined };

const navEntries: NavEntry[] = [
  { href: "/",                    label: "Overview",          icon: Home },
  { href: "/dashboard",           label: "Dashboard",         icon: LayoutDashboard },
  { separator: "Incident Triage" },
  { href: "/triage",              label: "Ticket Triage",     icon: Ticket },
  { href: "/incidents",           label: "Live Incidents",    icon: AlertTriangle },
  { href: "/ci",                  label: "CI Pipeline",       icon: GitBranch },
  { href: "/build-deploy",        label: "Build & Deploy",    icon: Rocket },
  { href: "/mergegate",           label: "MergeGate",         icon: GitMerge },
  { separator: "AI Intelligence" },
  { href: "/knowledge-base",      label: "Knowledge Base",    icon: BookOpen },
  { href: "/knowledge-analytics", label: "KM Analytics",      icon: Brain },
  { href: "/approvals",           label: "Approvals",         icon: ClipboardList },
  { href: "/sla",                 label: "SLA Guard",         icon: Clock },
  { href: "/correlation",         label: "Alert Correlation", icon: Link2 },
  { href: "/analytics",           label: "Telemetry",         icon: LineChart },
  { separator: "Platform Ops" },
  { href: "/audit",               label: "Audit Trail",       icon: ScrollText },
  { href: "/settings",            label: "Settings",          icon: Settings },
  { href: "/ccep",                label: "CCEP Engine",       icon: BarChart3 },
  { href: "/weight-drift",        label: "Model Drift",       icon: Sliders },
  { href: "/onboarding",          label: "Setup Wizard",      icon: SlidersHorizontal },
];

// Persistent module-level scroll position across route changes
let savedSidebarScrollTop = 0;

function SidebarInner({ onClose }: { onClose?: () => void }) {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const forceExpanded = Boolean(onClose);
  const isExpanded = true;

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

  const isUp = reachable && health?.db !== false;
  const isDegraded = reachable && health?.db === false;
  const bgClass = isUp
    ? "bg-emerald-50/80 border-emerald-200/60"
    : isDegraded
      ? "bg-amber-50/80 border-amber-200/60"
      : "bg-slate-100/80 border-slate-200";
  const dotClass = isUp ? "bg-emerald-500" : isDegraded ? "bg-amber-500" : "bg-rose-500";
  const textClass = isUp ? "text-emerald-800" : isDegraded ? "text-amber-800" : "text-slate-600";
  const statusLabel = reachable === null ? "CHECKING..." : isUp ? "ENGINE ONLINE" : isDegraded ? "DB DEGRADED" : "OFFLINE";
  const rightLabel = health ? `v${health.version}` : "—";

  return (
    <AceternitySidebarBody
      pinned={true}
      forceExpanded={forceExpanded}
      className={forceExpanded ? "flex" : "hidden md:flex"}
    >
      {/* Brand Header */}
      <div className="py-4 px-4 border-b border-slate-200 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <BrandLogo size={36} />

            <div className="min-w-0 whitespace-nowrap">
              <div className="flex items-center gap-1.5">
                <p className="font-bold text-sm text-slate-900 tracking-tight">NexAgent</p>
                <span className="px-1.5 py-0.5 text-[9px] font-semibold tracking-wider rounded bg-blue-50 text-blue-700 border border-blue-200">
                  AI OPS
                </span>
              </div>
              <p className="text-[10px] text-slate-600 font-mono">CCEP Core v2.4</p>
            </div>
          </div>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center justify-center size-10 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors md:hidden shrink-0 cursor-pointer"
              aria-label="Close navigation"
            >
              <X size={16} />
            </button>
          )}
        </div>

        {/* Live status pill from GET /health */}
        <div
          className={cn(
            "mt-3.5 py-1.5 rounded-lg border flex items-center transition-all",
            isExpanded ? "px-2.5 justify-between" : "px-0 justify-center",
            bgClass
          )}
          title={!isExpanded ? `${statusLabel} (${rightLabel})` : undefined}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} />
            {isExpanded && (
              <span className={`text-[10px] font-mono font-medium truncate ${textClass}`}>
                {statusLabel}
              </span>
            )}
          </div>
          {isExpanded && (
            <span className={`text-[10px] font-mono font-semibold shrink-0 ${textClass}`}>
              {rightLabel}
            </span>
          )}
        </div>
      </div>

      {/* Navigation Links — strictly NexAgent routes */}
      <nav
        ref={navRef}
        onScroll={handleNavScroll}
        className="flex-1 px-2.5 py-4 space-y-0.5 overflow-y-auto overscroll-contain"
      >
        {navEntries.map((item, idx) => {
          if ("separator" in item && item.separator) {
            return isExpanded ? (
              <div key={`sep-${idx}`} className="pt-4 pb-1.5 px-2.5 section-separator">
                <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-600 whitespace-nowrap">
                  {item.separator}
                </p>
              </div>
            ) : (
              <div key={`sep-${idx}`} className="my-2.5 mx-2 border-t border-slate-200/80" />
            );
          }

          const navItem = item as { href: string; label: string; icon: React.ElementType };
          const active = pathname === navItem.href;
          const Icon = navItem.icon;

          return (
            <AceternitySidebarLink
              key={navItem.href}
              active={active}
              pinned={true}
              forceExpanded={forceExpanded}
              onClick={onClose}
              link={{
                href: navItem.href,
                label: navItem.label,
                icon: (
                  <Icon
                    size={16}
                    className={cn(
                      "transition-colors duration-150 shrink-0",
                      active ? "text-white" : "text-slate-500 group-hover/sidebar:text-slate-900"
                    )}
                  />
                ),
              }}
            />
          );
        })}
      </nav>

      {/* User Capsule */}
      {user && (
        <div
          className={cn(
            "py-3.5 border-t border-slate-200/80 bg-slate-50/60 shrink-0",
            isExpanded ? "px-3.5" : "px-2"
          )}
        >
          <div className={cn("flex items-center", isExpanded ? "justify-between gap-2" : "justify-center")}>
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className="w-8 h-8 rounded-full bg-slate-900 flex items-center justify-center text-white text-xs font-semibold shrink-0"
                title={!isExpanded ? `${user.name} (${user.role})` : undefined}
              >
                {user.name?.[0]?.toUpperCase() ?? "A"}
              </div>
              {isExpanded && (
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-800 truncate">{user.name}</p>
                  <p className="text-[10px] text-slate-500 truncate uppercase font-mono">{user.role}</p>
                </div>
              )}
            </div>
            {isExpanded && (
              <button
                type="button"
                onClick={logout}
                className="inline-flex items-center justify-center size-9 rounded-lg text-slate-700 hover:text-rose-700 hover:bg-slate-100 transition-colors shrink-0 cursor-pointer"
                title="Logout"
                aria-label="Logout"
              >
                <LogOut size={14} />
              </button>
            )}
          </div>
        </div>
      )}
    </AceternitySidebarBody>
  );
}

export function Sidebar({ onClose }: { onClose?: () => void }) {
  return (
    <AceternitySidebarProvider open={true} animate={false}>
      <SidebarInner onClose={onClose} />
    </AceternitySidebarProvider>
  );
}
