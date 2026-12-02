"use client";

import React, { useRef, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

function PointerCursor({
  className,
  ...props
}: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      stroke="currentColor"
      fill="currentColor"
      strokeWidth="1"
      strokeLinecap="round"
      strokeLinejoin="round"
      viewBox="0 0 16 16"
      height="1em"
      width="1em"
      xmlns="http://www.w3.org/2000/svg"
      className={cn("h-5 w-5", className)}
      {...props}
    >
      <path d="M14.082 2.182a.5.5 0 0 1 .103.557L8.528 15.467a.5.5 0 0 1-.917-.007L5.57 10.694.803 8.652a.5.5 0 0 1-.006-.916l12.728-5.657a.5.5 0 0 1 .556.103z" />
    </svg>
  );
}

/**
 * Aceternity PointerHighlight — animates an expanding bounding box and cursor arrow
 * around highlighted headline text, built cleanly on framer-motion + Tailwind 3.4.
 */
export function PointerHighlight({
  children,
  rectangleClassName,
  pointerClassName,
  containerClassName,
}: {
  children: React.ReactNode;
  rectangleClassName?: string;
  pointerClassName?: string;
  containerClassName?: string;
}) {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const { width, height } = el.getBoundingClientRect();
      setDimensions({ width, height });
    };

    updateSize();

    if (typeof ResizeObserver === "undefined") return;
    const resizeObserver = new ResizeObserver(() => {
      updateSize();
    });

    resizeObserver.observe(el);
    return () => resizeObserver.disconnect();
  }, []);

  return (
    <span
      className={cn("relative inline-block px-2 py-0.5 mt-1", containerClassName)}
      ref={containerRef}
    >
      <span className="relative z-10">{children}</span>
      {dimensions.width > 0 && dimensions.height > 0 && (
        <motion.span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0"
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.45, ease: "easeOut" }}
        >
          <motion.span
            className={cn(
              "block absolute inset-0 rounded-lg border border-cyan-400/70 bg-cyan-500/10",
              rectangleClassName
            )}
            initial={{ width: 0, height: 0 }}
            whileInView={{
              width: dimensions.width,
              height: dimensions.height,
            }}
            viewport={{ once: true }}
            transition={{ duration: 0.9, ease: "easeInOut" }}
          />
          <motion.span
            className="pointer-events-none absolute block"
            initial={{ opacity: 0 }}
            whileInView={{
              opacity: 1,
              x: dimensions.width + 4,
              y: dimensions.height + 4,
            }}
            viewport={{ once: true }}
            style={{ rotate: -90 }}
            transition={{
              opacity: { duration: 0.15, ease: "easeInOut" },
              duration: 0.9,
              ease: "easeInOut",
            }}
          >
            <PointerCursor className={cn("h-5 w-5 text-cyan-400", pointerClassName)} />
          </motion.span>
        </motion.span>
      )}
    </span>
  );
}
