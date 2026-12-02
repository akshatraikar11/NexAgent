"use client";

import React, { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";

export interface StatefulButtonProps
  extends Omit<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    "onAnimationStart" | "onDragStart" | "onDragEnd" | "onDrag"
  > {
  /** Controlled loading state (e.g. SSE pipeline streaming or form saving flag) */
  loading?: boolean;
  /** Controlled completion state (triggers temporary emerald checkmark confirmation) */
  succeeded?: boolean;
  /** Optional text displayed next to the spinner while loading */
  loadingLabel?: string;
  /** Pill size variant */
  size?: "sm" | "md";
  children: React.ReactNode;
}

/**
 * Aceternity-style animated stateful submit/send button built on framer-motion.
 * Supports both promise-returning onClick handlers and controlled loading/succeeded props.
 */
export function StatefulButton({
  className,
  children,
  loading: controlledLoading,
  succeeded: controlledSucceeded,
  loadingLabel,
  size = "md",
  disabled,
  onClick,
  type = "button",
  ...props
}: StatefulButtonProps) {
  const [internalPhase, setInternalPhase] = useState<"idle" | "loading" | "success">("idle");
  const prevLoadingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  // Detect controlled loading -> idle transition paired with succeeded=true
  useEffect(() => {
    const wasLoading = prevLoadingRef.current;
    prevLoadingRef.current = Boolean(controlledLoading);

    if (controlledLoading) {
      if (timerRef.current) clearTimeout(timerRef.current);
      setInternalPhase("loading");
      return;
    }

    if (wasLoading && !controlledLoading) {
      if (controlledSucceeded) {
        setInternalPhase("success");
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setInternalPhase("idle"), 1800);
      } else {
        setInternalPhase("idle");
      }
    }
  }, [controlledLoading, controlledSucceeded]);

  // Also pulse success when succeeded flips false -> true asynchronously (e.g. SSE completes slightly later)
  const prevSuccessRef = useRef(Boolean(controlledSucceeded));
  useEffect(() => {
    const prevSuccess = prevSuccessRef.current;
    prevSuccessRef.current = Boolean(controlledSucceeded);
    if (!controlledLoading && !prevSuccess && controlledSucceeded) {
      setInternalPhase("success");
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setInternalPhase("idle"), 1800);
    }
  }, [controlledSucceeded, controlledLoading]);

  const isControlled = controlledLoading !== undefined;
  const activePhase =
    isControlled && controlledLoading
      ? "loading"
      : internalPhase;

  async function handleClick(e: React.MouseEvent<HTMLButtonElement>) {
    if (disabled || activePhase === "loading") return;

    if (!onClick) return;
    const maybePromise = onClick(e) as unknown;
    if (
      !isControlled &&
      maybePromise &&
      typeof (maybePromise as Promise<unknown>).then === "function"
    ) {
      setInternalPhase("loading");
      try {
        await maybePromise;
        setInternalPhase("success");
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setInternalPhase("idle"), 1800);
      } catch {
        setInternalPhase("idle");
      }
    }
  }

  return (
    <motion.button
      type={type}
      disabled={disabled || activePhase === "loading"}
      onClick={handleClick}
      layout
      whileTap={disabled || activePhase === "loading" ? undefined : { scale: 0.98 }}
      className={cn(
        "inline-flex cursor-pointer items-center justify-center gap-2 rounded-full font-semibold text-white transition-all duration-200 ring-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500/60 disabled:opacity-55 disabled:cursor-not-allowed shadow-sm",
        activePhase === "success"
          ? "bg-emerald-600 hover:bg-emerald-600 hover:ring-2 hover:ring-emerald-500/40"
          : "bg-slate-900 hover:bg-slate-800 hover:ring-2 hover:ring-slate-900/30",
        size === "sm" ? "h-8 px-4 text-xs min-w-[128px]" : "h-9 px-5 text-sm min-w-[144px]",
        className
      )}
      {...props}
    >
      <AnimatePresence mode="wait" initial={false}>
        {activePhase === "loading" && (
          <motion.span
            key="loader"
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.6 }}
            transition={{ duration: 0.15 }}
            className="inline-flex items-center gap-2"
          >
            <motion.svg
              animate={{ rotate: 360 }}
              transition={{ duration: 0.75, repeat: Infinity, ease: "linear" }}
              xmlns="http://www.w3.org/2000/svg"
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0 text-cyan-300"
            >
              <path d="M12 3a9 9 0 1 0 9 9" />
            </motion.svg>
            {loadingLabel ? <span>{loadingLabel}</span> : null}
          </motion.span>
        )}

        {activePhase === "success" && (
          <motion.span
            key="check"
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.6 }}
            transition={{ duration: 0.18 }}
            className="inline-flex items-center gap-1.5"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0 text-white"
            >
              <motion.path
                d="M20 6 9 17l-5-5"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.25, ease: "easeOut" }}
              />
            </svg>
            <span>Done</span>
          </motion.span>
        )}

        {activePhase === "idle" && (
          <motion.span
            key="idle"
            initial={{ opacity: 0, y: 2 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -2 }}
            transition={{ duration: 0.14 }}
            className="inline-flex items-center justify-center"
          >
            {children}
          </motion.span>
        )}
      </AnimatePresence>
    </motion.button>
  );
}
