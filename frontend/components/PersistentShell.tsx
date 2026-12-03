"use client";

import { usePathname } from "next/navigation";
import { AppShell } from "./AppShell";

const STANDALONE_ROUTES = ["/login", "/signup", "/onboarding"];

/**
 * Keeps AppShell (Sidebar + Header + ErrorBoundary) mounted once at the root layout
 * across app navigations, avoiding unmount/remount jank and duplicate health requests.
 */
export function PersistentShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isStandalone = STANDALONE_ROUTES.some(
    (route) => pathname === route || pathname?.startsWith(`${route}/`)
  );

  if (isStandalone) {
    return <>{children}</>;
  }

  return <AppShell>{children}</AppShell>;
}
