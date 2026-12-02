"use client";

import * as React from "react";
import { useMotionTemplate, useMotionValue, motion } from "framer-motion";
import { cn } from "@/lib/utils";

/**
 * Aceternity-inspired radial spotlight input wrapper.
 * Uses Tailwind 3.4 + existing framer-motion to match NexAgent's design tokens.
 */
export type SpotlightInputProps = React.InputHTMLAttributes<HTMLInputElement>;

export const SpotlightInput = React.forwardRef<HTMLInputElement, SpotlightInputProps>(
  ({ className, type, ...props }, ref) => {
    const radius = 110;
    const [visible, setVisible] = React.useState(false);

    const mouseX = useMotionValue(0);
    const mouseY = useMotionValue(0);

    function handleMouseMove({ currentTarget, clientX, clientY }: React.MouseEvent<HTMLDivElement>) {
      const { left, top } = currentTarget.getBoundingClientRect();
      mouseX.set(clientX - left);
      mouseY.set(clientY - top);
    }

    return (
      <motion.div
        style={{
          background: useMotionTemplate`
            radial-gradient(
              ${visible ? `${radius}px` : "0px"} circle at ${mouseX}px ${mouseY}px,
              #38bdf8,
              transparent 80%
            )
          `,
        }}
        onMouseMove={handleMouseMove}
        onMouseEnter={() => setVisible(true)}
        onMouseLeave={() => setVisible(false)}
        className="p-[2px] rounded-xl transition duration-300 group/input"
      >
        <input
          type={type}
          className={cn(
            "flex h-10 w-full border border-slate-200 bg-slate-50/90 text-slate-900 rounded-[10px] px-3.5 py-2 text-sm shadow-subtle transition duration-300 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500/40 focus-visible:bg-white disabled:cursor-not-allowed disabled:opacity-50 group-hover/input:border-transparent",
            className
          )}
          ref={ref}
          {...props}
        />
      </motion.div>
    );
  }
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
    <>
      <span className="group-hover/btn:opacity-100 block transition duration-500 opacity-0 absolute h-px w-full -bottom-px inset-x-0 bg-gradient-to-r from-transparent via-cyan-400 to-transparent" />
      <span className="group-hover/btn:opacity-100 blur-sm block transition duration-500 opacity-0 absolute h-px w-1/2 mx-auto -bottom-px inset-x-10 bg-gradient-to-r from-transparent via-indigo-500 to-transparent" />
    </>
  );
}
