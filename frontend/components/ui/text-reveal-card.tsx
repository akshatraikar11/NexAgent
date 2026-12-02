"use client";

import React, { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

/**
 * Clean non-gradient TextRevealCard built on framer-motion + Tailwind 3.4.
 * Compares uncalibrated single-prompt LLM confidence against NexAgent's CCEP gate.
 */
export function TextRevealCard({
  text,
  revealText,
  children,
  className,
}: {
  text: string;
  revealText: string;
  children?: React.ReactNode;
  className?: string;
}) {
  const [widthPercentage, setWidthPercentage] = useState(0);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [left, setLeft] = useState(0);
  const [localWidth, setLocalWidth] = useState(0);
  const [isMouseOver, setIsMouseOver] = useState(false);

  useEffect(() => {
    const updateBounds = () => {
      if (cardRef.current) {
        const rect = cardRef.current.getBoundingClientRect();
        setLeft(rect.left);
        setLocalWidth(rect.width);
      }
    };
    updateBounds();
    window.addEventListener("resize", updateBounds);
    return () => window.removeEventListener("resize", updateBounds);
  }, []);

  function handlePointerUpdate(clientX: number) {
    if (!cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    const activeLeft = rect.left || left;
    const activeWidth = rect.width || localWidth || 1;
    const relativeX = clientX - activeLeft;
    const pct = Math.max(0, Math.min(100, (relativeX / activeWidth) * 100));
    setWidthPercentage(pct);
  }

  function mouseLeaveHandler() {
    setIsMouseOver(false);
    setWidthPercentage(0);
  }

  function mouseEnterHandler() {
    if (cardRef.current) {
      const rect = cardRef.current.getBoundingClientRect();
      setLeft(rect.left);
      setLocalWidth(rect.width);
    }
    setIsMouseOver(true);
  }

  return (
    <div
      ref={cardRef}
      onMouseEnter={mouseEnterHandler}
      onMouseLeave={mouseLeaveHandler}
      onMouseMove={(e) => handlePointerUpdate(e.clientX)}
      onTouchStart={mouseEnterHandler}
      onTouchEnd={mouseLeaveHandler}
      onTouchMove={(e) => {
        if (e.touches[0]) handlePointerUpdate(e.touches[0].clientX);
      }}
      className={cn(
        "bg-white border border-slate-200 w-full rounded-2xl p-6 md:p-8 relative overflow-hidden shadow-subtle select-none",
        className
      )}
    >
      {children}

      <div className="h-24 md:h-28 relative flex items-center overflow-hidden mt-3 rounded-xl border border-slate-200 bg-slate-50 px-5">
        {/* Revealed Solid Contrast Layer */}
        <motion.div
          style={{ width: "100%" }}
          animate={{
            opacity: widthPercentage > 0 ? 1 : 0,
            clipPath: `inset(0 ${100 - widthPercentage}% 0 0)`,
          }}
          transition={isMouseOver ? { duration: 0 } : { duration: 0.35 }}
          className="absolute inset-0 bg-slate-900 z-20 will-change-transform flex items-center px-5"
        >
          <p className="text-lg sm:text-2xl md:text-3xl font-bold font-display text-white leading-tight">
            {revealText}
          </p>
        </motion.div>

        {/* Clean Solid Scanline Divider */}
        <motion.div
          animate={{
            left: `${widthPercentage}%`,
            opacity: widthPercentage > 0 ? 1 : 0,
          }}
          transition={isMouseOver ? { duration: 0 } : { duration: 0.35 }}
          className="h-full w-[2px] bg-slate-900 absolute top-0 bottom-0 z-30 will-change-transform"
        />

        {/* Default Unhovered Text */}
        <div className="relative z-10">
          <p className="text-lg sm:text-2xl md:text-3xl font-bold font-display text-slate-400 leading-tight">
            {text}
          </p>
        </div>
      </div>
    </div>
  );
}

export function TextRevealCardTitle({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <h2 className={cn("text-slate-900 text-base md:text-lg font-bold font-display mb-1", className)}>
      {children}
    </h2>
  );
}

export function TextRevealCardDescription({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p className={cn("text-slate-500 text-xs md:text-sm max-w-3xl leading-relaxed", className)}>
      {children}
    </p>
  );
}
