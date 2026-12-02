"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export type SpotlightInputProps = React.InputHTMLAttributes<HTMLInputElement>;

/** Clean Next.js/Vercel-style monochrome form input wrapper (non-gradient). */
export const SpotlightInput = React.forwardRef<HTMLInputElement, SpotlightInputProps>(
  ({ className, type, ...props }, ref) => (
    <input
      type={type}
      className={cn(
        "flex h-10 w-full border border-slate-300 bg-white text-slate-900 rounded-xl px-3.5 py-2 text-sm shadow-subtle transition-colors placeholder:text-slate-400 focus-visible:outline-none focus-visible:border-slate-900 focus-visible:ring-2 focus-visible:ring-slate-900/10 disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      ref={ref}
      {...props}
    />
  )
);
SpotlightInput.displayName = "SpotlightInput";

export const AceternityLabel = React.forwardRef<
  HTMLLabelElement,
  React.LabelHTMLAttributes<HTMLLabelElement>
>(({ className, ...props }, ref) => (
  <label
    ref={ref}
    className={cn(
      "text-xs font-semibold text-slate-700 leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70",
      className
    )}
    {...props}
  />
));
AceternityLabel.displayName = "AceternityLabel";

export function LabelInputContainer({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={cn("flex flex-col space-y-1.5 w-full", className)}>{children}</div>;
}

export function BottomGradient() {
  return (
    <span className="group-hover/btn:opacity-100 block transition duration-300 opacity-0 absolute h-[2px] w-full bottom-0 inset-x-0 bg-slate-700 rounded-b-xl" />
  );
}
