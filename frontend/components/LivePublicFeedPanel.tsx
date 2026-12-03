"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type LiveFeedResponse, type RunPipelinePayload } from "@/lib/api";
import { Input } from "@/components/ui/input";
import { Radio, RefreshCw, ExternalLink, AlertCircle } from "lucide-react";

const SUGGESTED_REPOS = ["expressjs/express", "vitejs/vite", "vercel/next.js"];

export interface LivePublicFeedPanelProps<T extends Record<string, unknown>> {
  pipelineType: Extract<
    RunPipelinePayload["pipelineType"],
    "TICKET_TRIAGE" | "INCIDENT_RESPONSE" | "CI_TRIAGE" | "BUILD_DEPLOY" | "MERGEGATE"
  >;
  showRepoInput?: boolean;
  defaultRepo?: string;
  selectedIndex: number;
  disabled?: boolean;
  renderTitle: (item: T) => string;
  renderMeta: (item: T) => string;
  renderBadge?: (item: T) => string | undefined;
  onFeedLoaded: (items: T[], response: LiveFeedResponse<T>) => void;
  onSelect: (item: T, index: number) => void;
}

export function LivePublicFeedPanel<T extends Record<string, unknown>>({
  pipelineType,
  showRepoInput = false,
  defaultRepo = "expressjs/express",
  selectedIndex,
  disabled = false,
  renderTitle,
  renderMeta,
  renderBadge,
  onFeedLoaded,
  onSelect,
}: LivePublicFeedPanelProps<T>) {
  const [repoInput, setRepoInput] = useState(defaultRepo);
  const [feed, setFeed] = useState<LiveFeedResponse<T> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFeed = useCallback(
    async (targetRepo?: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.pipelines.liveFeed<T>(
          pipelineType,
          showRepoInput ? (targetRepo ?? repoInput) : undefined
        );
        setFeed(res);
        onFeedLoaded(res.items ?? [], res);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pipelineType, showRepoInput]
  );

  useEffect(() => {
    void loadFeed(defaultRepo);
  }, [loadFeed, defaultRepo]);

  const items = feed?.items ?? [];

  return (
    <div className="space-y-3 p-3.5 rounded-xl border border-indigo-200 bg-indigo-50/50">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-950">
            <Radio size={13} className="text-indigo-600" />
            {feed?.provider ?? "Loading Live Public Feed..."}
          </span>
          {feed && (
            <span
              className={`px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase ${
                feed.source === "live_api"
                  ? "bg-emerald-100 text-emerald-800 border border-emerald-200"
                  : "bg-amber-100 text-amber-900 border border-amber-200"
              }`}
            >
              {feed.source === "live_api" ? "Live API" : "Cached Dataset"}
            </span>
          )}
        </div>

        <button
          type="button"
          disabled={disabled || loading}
          onClick={() => void loadFeed(repoInput)}
          className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-white hover:bg-slate-50 border border-indigo-200 text-indigo-900 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
        >
          <RefreshCw size={11} className={loading ? "animate-spin" : ""} />
          {loading ? "Fetching..." : "Refresh Feed"}
        </button>
      </div>

      {showRepoInput && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 flex-1 min-w-[200px] max-w-xs">
            <Input
              value={repoInput}
              onChange={(e) => setRepoInput(e.target.value)}
              disabled={disabled || loading}
              placeholder="owner/repo (e.g. expressjs/express)"
              className="h-8 text-xs bg-white"
            />
            <button
              type="button"
              disabled={disabled || loading || !repoInput.trim()}
              onClick={() => void loadFeed(repoInput)}
              className="h-8 px-2.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50 shrink-0"
            >
              Load Repo
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {SUGGESTED_REPOS.map((repo) => (
              <button
                key={repo}
                type="button"
                disabled={disabled || loading}
                onClick={() => {
                  setRepoInput(repo);
                  void loadFeed(repo);
                }}
                className={`text-[11px] font-mono px-2 py-1 rounded border transition-colors cursor-pointer ${
                  repoInput === repo
                    ? "bg-indigo-600 text-white border-indigo-600 font-semibold"
                    : "bg-white border-indigo-200 text-indigo-900 hover:bg-indigo-50"
                }`}
              >
                {repo}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
          <AlertCircle size={13} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <div className="rounded-lg bg-white border border-indigo-200/80 px-3 py-2.5 text-xs text-slate-600">
          No recent items returned from this feed. Try switching repositories (for example{" "}
          <span className="font-mono">vitejs/vite</span> or <span className="font-mono">vercel/next.js</span>) or refreshing.
        </div>
      )}

      {items.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {items.slice(0, 6).map((item, idx) => {
            const badge = renderBadge?.(item);
            const htmlUrl = typeof item.htmlUrl === "string" ? item.htmlUrl : undefined;
            const selected = idx === selectedIndex;
            return (
              <div
                key={idx}
                onClick={() => !disabled && onSelect(item, idx)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (!disabled && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    onSelect(item, idx);
                  }
                }}
                className={`rounded-lg p-2.5 border text-left transition-colors cursor-pointer ${
                  selected
                    ? "border-indigo-600 bg-white ring-1 ring-indigo-600"
                    : "border-indigo-200/80 bg-white/85 hover:bg-white"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {badge && (
                      <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 shrink-0">
                        {badge}
                      </span>
                    )}
                    <span className="text-[10px] text-slate-500 truncate">
                      {typeof item.sourceLabel === "string" ? item.sourceLabel : ""}
                    </span>
                  </div>
                  {htmlUrl && (
                    <a
                      href={htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="text-slate-400 hover:text-indigo-600 shrink-0"
                      title="Open original public record"
                    >
                      <ExternalLink size={11} />
                    </a>
                  )}
                </div>
                <p className="text-xs font-medium text-slate-900 line-clamp-2 leading-snug">
                  {renderTitle(item)}
                </p>
                <p className="text-[11px] font-mono text-slate-500 mt-1 truncate">
                  {renderMeta(item)}
                </p>
              </div>
            );
          })}
        </div>
      )}

      <p className="text-[11px] text-indigo-900/80">
        Read-only evaluation: real external data runs through NexAgent&apos;s guardrails, LLM diagnosis, and CCEP gate without mutating public repositories or trackers.
      </p>
    </div>
  );
}
