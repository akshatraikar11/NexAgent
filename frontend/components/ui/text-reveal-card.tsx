"use client";

import React, { useEffect, useRef, useState, memo } from "react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

interface StarSpec {
  topPct: number;
  leftPct: number;
  dx: number;
  dy: number;
  opacity: number;
  duration: number;
}

const Stars = memo(function Stars() {
  const [stars, setStars] = useState<StarSpec[]>([]);

  // Client-only star generation avoids Next.js SSR Math.random() hydration mismatches
  useEffect(() => {
    const generated: StarSpec[] = Array.from({ length: 64 }, () => ({
      topPct: Math.random() * 100,
      leftPct: Math.random() * 100,
      dx: Math.random() * 2 - 1,
      dy: Math.random() * 2 - 1,
      opacity: Math.random() * 0.7 + 0.25,
      duration: Math.random() * 8 + 14,
    }));
    setStars(generated);
  }, []);

  return (
    <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
      {stars.map((s, i) => (
        <motion.span
          key={`star-${i}`}
          animate={{
            top: `calc(${s.topPct}% + ${s.dy}px)`,
            left: `calc(${s.leftPct}% + ${s.dx}px)`,
            opacity: [s.opacity, 0.95, 0.2],
            scale: [1, 1.25, 0.85],
          }}
          transition={{
            duration: s.duration,
            repeat: Infinity,
            ease: "linear",
          }}
          style={{
            position: "absolute",
            top: `${s.topPct}%`,
            left: `${s.leftPct}%`,
            width: "2px",
            height: "2px",
            backgroundColor: "white",
            borderRadius: "9999px",
            zIndex: 1,
          }}
          className="inline-block"
        />
      ))}
    </div>
  );
});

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

  const rotateDeg = (widthPercentage - 50) * 0.1;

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
        "bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 border border-slate-800/80 w-full rounded-2xl p-6 md:p-8 relative overflow-hidden shadow-xl select-none",
        className
      )}
    >
      {children}

      <div className="h-28 md:h-32 relative flex items-center overflow-hidden mt-2">
        {/* Revealed Layer */}
        <motion.div
          style={{ width: "100%" }}
          animate={
            isMouseOver
              ? {
                  opacity: widthPercentage > 0 ? 1 : 0,
                  clipPath: `inset(0 ${100 - widthPercentage}% 0 0)`,
                }
              : {
                  opacity: widthPercentage > 0 ? 1 : 0,
                  clipPath: `inset(0 ${100 - widthPercentage}% 0 0)`,
                }
          }
          transition={isMouseOver ? { duration: 0 } : { duration: 0.4 }}
          className="absolute bg-slate-950 z-20 will-change-transform py-4"
        >
          <p
            style={{ textShadow: "4px 4px 15px rgba(56,189,248,0.35)" }}
            className="text-xl sm:text-3xl md:text-4xl font-extrabold font-display text-transparent bg-clip-text bg-gradient-to-r from-cyan-300 via-sky-200 to-indigo-300 leading-tight"
          >
            {revealText}
          </p>
        </motion.div>

        {/* Moving Scanline Beam */}
        <motion.div
          animate={{
            left: `${widthPercentage}%`,
            rotate: `${rotateDeg}deg`,
            opacity: widthPercentage > 0 ? 1 : 0,
          }}
          transition={isMouseOver ? { duration: 0 } : { duration: 0.4 }}
          className="h-32 w-[4px] bg-gradient-to-b from-transparent via-cyan-400 to-transparent absolute z-50 will-change-transform shadow-[0_0_16px_rgba(34,211,238,0.8)]"
        />

        {/* Default Unhovered Text */}
        <div className="overflow-hidden [mask-image:linear-gradient(to_bottom,transparent,white,transparent)] py-4">
          <p className="text-xl sm:text-3xl md:text-4xl font-extrabold font-display bg-clip-text text-transparent bg-gradient-to-b from-slate-300 to-slate-500 leading-tight">
            {text}
          </p>
          <Stars />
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
    <h2 className={cn("text-white text-base md:text-lg font-bold font-display mb-1.5", className)}>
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
    <p className={cn("text-slate-400 text-xs md:text-sm max-w-2xl leading-relaxed", className)}>
      {children}
    </p>
  );
}
