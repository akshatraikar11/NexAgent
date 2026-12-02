"use client";

import React, { useState, createContext, useContext } from "react";
import Link, { type LinkProps } from "next/link";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

export interface AceternityNavLink {
  label: string;
  href: string;
  icon: React.ReactNode;
}

interface SidebarContextProps {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  animate: boolean;
}

const SidebarContext = createContext<SidebarContextProps | undefined>(undefined);

export function useAceternitySidebar(): SidebarContextProps {
  const ctx = useContext(SidebarContext);
  if (!ctx) {
    throw new Error("useAceternitySidebar must be used within AceternitySidebarProvider");
  }
  return ctx;
}

export function AceternitySidebarProvider({
  children,
  open: openProp,
  setOpen: setOpenProp,
  animate = true,
}: {
  children: React.ReactNode;
  open?: boolean;
  setOpen?: React.Dispatch<React.SetStateAction<boolean>>;
  animate?: boolean;
}) {
  const [openState, setOpenState] = useState(false);
  const open = openProp !== undefined ? openProp : openState;
  const setOpen = setOpenProp !== undefined ? setOpenProp : setOpenState;

  return (
    <SidebarContext.Provider value={{ open, setOpen, animate }}>
      {children}
    </SidebarContext.Provider>
  );
}

export function AceternitySidebarBody({
  className,
  pinned = false,
  forceExpanded = false,
  children,
}: {
  className?: string;
  pinned?: boolean;
  forceExpanded?: boolean;
  children?: React.ReactNode;
}) {
  const { open, setOpen, animate } = useAceternitySidebar();
  const isExpanded = forceExpanded || pinned || open;

  return (
    <motion.aside
      className={cn(
        "flex flex-col sidebar-light shrink-0 z-20 select-none overflow-hidden",
        forceExpanded ? "h-full" : "h-screen sticky top-0",
        className
      )}
      initial={false}
      animate={{
        width: animate ? (isExpanded ? "256px" : "72px") : "256px",
      }}
      transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
      onMouseEnter={() => {
        if (!forceExpanded && !pinned) setOpen(true);
      }}
      onMouseLeave={() => {
        if (!forceExpanded && !pinned) setOpen(false);
      }}
    >
      {children}
    </motion.aside>
  );
}

export function AceternitySidebarLink({
  link,
  active = false,
  pinned = false,
  forceExpanded = false,
  onClick,
  className,
  scroll = false,
  ...props
}: {
  link: AceternityNavLink;
  active?: boolean;
  pinned?: boolean;
  forceExpanded?: boolean;
  onClick?: () => void;
  className?: string;
  scroll?: boolean;
} & Omit<LinkProps, "href" | "onClick">) {
  const { open, animate } = useAceternitySidebar();
  const isExpanded = forceExpanded || pinned || open || !animate;

  return (
    <Link
      href={link.href}
      scroll={scroll}
      onClick={onClick}
      title={!isExpanded ? link.label : undefined}
      className={cn(
        "flex items-center h-9 rounded-xl text-xs font-medium border border-transparent transition-all duration-150 group/sidebar",
        isExpanded ? "justify-start gap-3 px-3" : "justify-center px-0",
        active
          ? "nav-active-bar font-semibold"
          : "text-slate-600 hover:text-slate-900 hover:bg-slate-100/80",
        className
      )}
      {...props}
    >
      <span className="shrink-0 flex items-center justify-center">{link.icon}</span>

      <motion.span
        initial={false}
        animate={{
          width: isExpanded ? "auto" : 0,
          opacity: isExpanded ? 1 : 0,
        }}
        transition={{ duration: 0.16, ease: "easeOut" }}
        className={cn(
          "whitespace-pre overflow-hidden truncate inline-block !p-0 !m-0 transition-transform duration-150",
          isExpanded && "group-hover/sidebar:translate-x-1"
        )}
      >
        {link.label}
      </motion.span>
    </Link>
  );
}
