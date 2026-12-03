import React from "react";
import { cn } from "@/lib/utils";

interface BrandLogoProps {
  size?: number;
  className?: string;
}

/**
 * Custom geometric NexAgent CCEP-gate monogram:
 * Chamfered obsidian frame with precision white structural pillars
 * bridged by an electric-blue autonomous signal vector and decision node.
 */
export function BrandLogo({ size = 36, className }: BrandLogoProps) {
  return (
    <div
      className={cn(
        "relative inline-flex items-center justify-center rounded-xl bg-[#0f172a] border border-slate-800 shadow-sm shrink-0 overflow-hidden",
        className
      )}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        {/* Subtle technical corner framing ticks */}
        <path d="M5 9V5H9" stroke="#334155" strokeWidth="1.2" strokeLinecap="round" />
        <path d="M31 27V31H27" stroke="#334155" strokeWidth="1.2" strokeLinecap="round" />

        {/* Left architectural pillar */}
        <path
          d="M10.5 25.5V10.5H13.6L21.4 20.6V10.5"
          stroke="#FFFFFF"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Right structural baseline leg */}
        <path
          d="M25.5 16.5V25.5H22.6L14.6 15.2"
          stroke="#94A3B8"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Active blue routed signal vector + calibrated decision gate node */}
        <path
          d="M14.2 14.5L23.2 11.2"
          stroke="#3B82F6"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <circle cx="25.5" cy="10.8" r="3" fill="#2563EB" />
        <circle cx="25.5" cy="10.8" r="1.35" fill="#93C5FD" />
      </svg>
    </div>
  );
}
