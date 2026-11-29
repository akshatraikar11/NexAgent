"use client";

import React, { useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";

interface SandboxPreviewProps {
  title?: string;
  rawHtml: string;
  height?: number | string;
  className?: string;
  onAction?: (actionName: string, data?: unknown) => void;
}

/**
 * SandboxPreview — Isolated iframe container for AI-generated code, patch previews,
 * and diagnostic runbook snippets.
 *
 * System Design:
 * - Uses HTML5 `sandbox="allow-scripts"` (strictly denies `allow-same-origin`,
 *   `allow-top-navigation`, `allow-modals`, and `allow-forms`) to prevent XSS.
 * - Bidirectional postMessage protocol for safe parent-iframe communication.
 * - Dynamic height auto-resizing via postMessage ResizeObserver event.
 */
export const SandboxPreview: React.FC<SandboxPreviewProps> = ({
  title = "AI Patch / Artifact Preview",
  rawHtml,
  height = "320px",
  className = "",
  onAction,
}) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [isReady, setIsReady] = useState(false);
  const [contentHeight, setContentHeight] = useState<number | null>(null);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      // Validate event source belongs to our iframe
      if (iframeRef.current && event.source === iframeRef.current.contentWindow) {
        if (event.data?.type === "SANDBOX_READY") {
          setIsReady(true);
        } else if (event.data?.type === "SANDBOX_RESIZE" && typeof event.data.height === "number") {
          setContentHeight(event.data.height);
        } else if (event.data?.type === "SANDBOX_ACTION") {
          onAction?.(event.data.action, event.data.data);
        }
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [onAction]);

  // Construct secure srcDoc with postMessage bootstrap
  const secureSrcDoc = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      margin: 0;
      padding: 16px;
      color: #e2e8f0;
      background: transparent;
      font-size: 13px;
      line-height: 1.5;
    }
    pre, code {
      font-family: "JetBrains Mono", Menlo, Consolas, monospace;
      background: rgba(15, 23, 42, 0.6);
      border-radius: 6px;
      padding: 2px 4px;
    }
    pre {
      padding: 12px;
      overflow-x: auto;
      border: 1px solid rgba(255, 255, 255, 0.1);
    }
  </style>
</head>
<body>
  <div id="sandbox-root">${rawHtml}</div>
  <script>
    window.addEventListener('load', function() {
      window.parent.postMessage({ type: 'SANDBOX_READY' }, '*');
      var root = document.getElementById('sandbox-root');
      if (root) {
        var h = document.body.scrollHeight;
        window.parent.postMessage({ type: 'SANDBOX_RESIZE', height: h }, '*');
      }
    });
  </script>
</body>
</html>
`;

  return (
    <div
      className={`rounded-xl border border-slate-800 bg-slate-950/80 backdrop-blur-md overflow-hidden ${className}`}
    >
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800 bg-slate-900/50">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          <span className="text-xs font-semibold text-slate-200">{title}</span>
          <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
            {isReady ? "Sandbox Ready" : "Initializing"}
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-slate-500">
          <span className="text-[11px] font-mono">sandbox=&quot;allow-scripts&quot;</span>
        </div>
      </div>

      <iframe
        ref={iframeRef}
        srcDoc={secureSrcDoc}
        sandbox="allow-scripts"
        title={title}
        style={{
          width: "100%",
          height: contentHeight ? `${contentHeight + 32}px` : height,
          border: "none",
        }}
        className="w-full transition-all duration-200"
      />
    </div>
  );
};

