"use client";

import React from "react";
import { cn } from "@/lib/utils";

interface CardSpotlightProps extends React.HTMLAttributes<HTMLDivElement> {
  radius?: number;
  color?: string;
  children: React.ReactNode;
}

/** Clean solid executive KPI card surface (non-gradient). */
export function CardSpotlight({
  children,
  radius: _radius,
  color: _color,
  className,
  ...props
}: CardSpotlightProps) {
  void _radius;
  void _color;
  return (
    <div
      className={cn(
        "p-6 rounded-2xl relative border border-slate-200 bg-white shadow-card hover:border-slate-300 transition-colors duration-200",
        className
      )}
      {...props}
    >
      <div className="relative z-10">{children}</div>
    </div>
  );
}
