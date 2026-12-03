"use client";
/**
 * usePipeline — shared hook for all pipeline execution pages.
 *
 * SSE + DB Hydration flow:
 *   1. POST /pipelines/run -> backend returns { runId } (202)
 *   2. GET /sse/token?runId=... -> connect EventSource to /sse/pipeline/:runId
 *   3. Backend replays buffered events + streams live STARTED / COMPLETED / FAILED updates
 *   4. Merges GET /pipelines/:runId stepResults, stepLogs, signalBreakdown, and executionMode
 *      so fast runs or dropped SSE streams still render full per-step diagnostics & resolution details.
 */

import { useState, useRef, useCallback, useEffect } from "react";
import { api, type PipelineRunDetail, type RunPipelinePayload, type SSEEvent, type StepLog } from "@/lib/api";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

const POLL_INTERVAL_MS = 600;
const MAX_POLL_ATTEMPTS = 80; // 48s max wait

export interface StepState {
  stepName: string;
  status: SSEEvent["status"];
  timestamp: string;
  latencyMs?: number;
  summary?: string;
  data?: unknown;
}

export interface LiveHostTelemetry {
  executed: boolean;
  platform: string;
  actionsTaken: string[];
  serviceStatus: string;
  dnsFlushed: boolean;
  gatewayPing: boolean;
  commandLogs: string[];
  summary: string;
  durationMs: number;
  verificationPassed?: boolean;
  errors?: string[];
}

export interface PipelineResult {
  runId: string;
  pipelineType?: string;
  ticketId?: string;
  decisionId?: string | null;
  hasOverride?: boolean;
  humanConfirmed?: { resolved: boolean; note?: string; confirmedAt: string } | null;
  decision: string;
  ccepScore: number;
  threshold?: number;
  executionMode?: string;
  isMockLLM?: boolean;
  status: string;
  llmResponse?: string;
  signalBreakdown?: Record<string, unknown>;
  stepResults?: Record<string, unknown>;
  liveHostTelemetry?: LiveHostTelemetry;
  totalDurationMs?: number;
}

function summarizeStepData(stepName: string, data: unknown): string | undefined {
  if (!data) return undefined;
  if (Array.isArray(data)) {
    if (stepName === "search_kb") {
      return data.length === 0
        ? "No prior KB articles matched (>= 0.45 similarity)"
        : `Matched ${data.length} KB solution(s) (top ${(Number((data[0] as { score?: number })?.score ?? 0) * 100).toFixed(0)}%)`;
    }
    return `${data.length} item(s)`;
  }
  if (typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (typeof rec.log === "string" && rec.log.trim()) return rec.log;
    if (typeof rec.action === "string") {
      return rec.action === "SHADOW_MODE_EVALUATED"
        ? `Shadow mode evaluated ${String(rec.shadowOutcome ?? "")} (external side effects held)`
        : rec.action;
    }
    if (typeof rec.summary === "string") return rec.summary;
    if (typeof rec.correlatedSummary === "string") return rec.correlatedSummary;
  }
  return undefined;
}

function buildStepsFromLogs(stepLogs: StepLog[] | undefined, stepResults: Record<string, unknown> | undefined): StepState[] {
  const fromLogs = (stepLogs ?? []).map((log): StepState => {
    const startMs = new Date(log.startedAt).getTime();
    const endMs = log.completedAt ? new Date(log.completedAt).getTime() : NaN;
    const latencyMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : undefined;
    const data = stepResults?.[log.stepName] ?? log.output;
    const mappedStatus: SSEEvent["status"] =
      log.status === "COMPLETED" ? "COMPLETED" : log.status === "FAILED" ? "FAILED" : "STARTED";
    return {
      stepName: log.stepName,
      status: mappedStatus,
      timestamp: log.completedAt ?? log.startedAt,
      latencyMs,
      summary: summarizeStepData(log.stepName, data),
      data,
    };
  });

  if (fromLogs.length > 0) return fromLogs;
  if (!stepResults) return [];

  return Object.entries(stepResults).map(([stepName, data]) => ({
    stepName,
    status: "COMPLETED",
    timestamp: new Date().toISOString(),
    summary: summarizeStepData(stepName, data),
    data,
  }));
}

export function usePipeline() {
  const [streaming, setStreaming] = useState(false);
  const [steps, setSteps] = useState<StepState[]>([]);
  const [rawLog, setRawLog] = useState<string[]>([]);
  const [result, setResult] = useState<PipelineResult | null>(null);
  const [error, setError] = useState("");

  const esRef = useRef<EventSource | null>(null);
  const stepTimers = useRef<Record<string, number>>({});
  const stepDataMap = useRef<Record<string, unknown>>({});
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runStartedAtRef = useRef<number>(0);
  const activeRunTokenRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      esRef.current?.close();
      if (pollRef.current) clearTimeout(pollRef.current);
    };
  }, []);

  const stop = useCallback(() => {
    activeRunTokenRef.current++;
    esRef.current?.close();
    esRef.current = null;
    if (pollRef.current) clearTimeout(pollRef.current);
    setStreaming(false);
  }, []);

  const hydrateFromRunDetail = useCallback((runId: string, run: PipelineRunDetail, runToken: number) => {
    if (runToken !== activeRunTokenRef.current) return;

    const runCtx = (run.context ?? {}) as Record<string, unknown>;
    const stepResults = (run.stepResults ?? runCtx.stepResults ?? {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(stepResults)) {
      stepDataMap.current[k] = v;
    }

    const hydratedSteps = buildStepsFromLogs(run.stepLogs, stepResults);
    if (hydratedSteps.length > 0) {
      setSteps((prev) => {
        if (prev.length === 0) return hydratedSteps;
        const merged = prev.map((existing) => {
          const match = hydratedSteps.find((h) => h.stepName === existing.stepName);
          if (!match) return existing;
          return {
            ...existing,
            status: match.status,
            latencyMs: existing.latencyMs ?? match.latencyMs,
            data: existing.data ?? match.data,
            summary: existing.summary ?? match.summary,
          };
        });
        for (const h of hydratedSteps) {
          if (!merged.some((m) => m.stepName === h.stepName)) {
            merged.push(h);
          }
        }
        return merged;
      });
    }

    setRawLog((prev) => {
      if (prev.some((line) => !line.startsWith("[SSE]"))) return prev;
      return hydratedSteps.map((s) => {
        const ts = new Date(s.timestamp).toLocaleTimeString();
        return `[${ts}] ${s.summary || `${s.stepName} → ${s.status}`}`;
      });
    });

    const totalDurationMs =
      run.completedAt && run.startedAt
        ? Math.max(0, new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime())
        : runStartedAtRef.current
          ? Date.now() - runStartedAtRef.current
          : undefined;

    setResult((prev) => ({
      runId,
      pipelineType: run.type ?? prev?.pipelineType,
      ticketId: (runCtx.ticketId as string | undefined) ?? prev?.ticketId,
      decisionId: run.decisionId ?? prev?.decisionId ?? null,
      hasOverride: run.hasOverride ?? prev?.hasOverride ?? false,
      humanConfirmed: run.humanConfirmed ?? prev?.humanConfirmed ?? null,
      decision: run.decision ?? prev?.decision ?? "PENDING",
      ccepScore: run.ccepScore ?? prev?.ccepScore ?? 0,
      threshold: run.threshold ?? prev?.threshold,
      executionMode: run.executionMode ?? prev?.executionMode,
      isMockLLM: run.isMockLLM ?? prev?.isMockLLM ?? false,
      status: run.status,
      llmResponse: run.llmResponse ?? (runCtx.llmResponse as string | undefined) ?? prev?.llmResponse,
      signalBreakdown: (run.signalBreakdown as Record<string, unknown> | undefined) ?? prev?.signalBreakdown,
      stepResults: Object.keys(stepResults).length > 0 ? stepResults : { ...stepDataMap.current },
      liveHostTelemetry: (run.liveHostTelemetry as LiveHostTelemetry | undefined) ?? prev?.liveHostTelemetry,
      totalDurationMs: totalDurationMs ?? prev?.totalDurationMs,
    }));
  }, []);

  const pollForResult = useCallback(
    (runId: string, runToken: number, attempt = 0) => {
      if (runToken !== activeRunTokenRef.current) return;
      if (attempt >= MAX_POLL_ATTEMPTS) {
        setError("Pipeline timed out waiting for result.");
        setStreaming(false);
        return;
      }
      pollRef.current = setTimeout(async () => {
        if (runToken !== activeRunTokenRef.current) return;
        try {
          const run = await api.pipelines.get(runId);
          if (run.status === "COMPLETED" || run.status === "FAILED") {
            hydrateFromRunDetail(runId, run, runToken);
            if (run.status === "FAILED" && run.error) {
              setError(run.error);
            }
            setStreaming(false);
          } else {
            hydrateFromRunDetail(runId, run, runToken);
            pollForResult(runId, runToken, attempt + 1);
          }
        } catch {
          pollForResult(runId, runToken, attempt + 1);
        }
      }, POLL_INTERVAL_MS);
    },
    [hydrateFromRunDetail]
  );

  const loadRun = useCallback(
    async (runId: string) => {
      const runToken = ++activeRunTokenRef.current;
      esRef.current?.close();
      esRef.current = null;
      if (pollRef.current) clearTimeout(pollRef.current);

      setError("");
      setSteps([]);
      setRawLog([]);
      setResult(null);
      stepTimers.current = {};
      stepDataMap.current = {};
      runStartedAtRef.current = 0;

      try {
        const run = await api.pipelines.get(runId);
        if (runToken !== activeRunTokenRef.current) return;
        hydrateFromRunDetail(runId, run, runToken);
        if (run.status === "FAILED" && run.error) {
          setError(run.error);
        } else if (run.status === "PENDING" || run.status === "RUNNING") {
          setStreaming(true);
          pollForResult(runId, runToken);
        } else {
          setStreaming(false);
        }
      } catch (err: unknown) {
        if (runToken !== activeRunTokenRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setStreaming(false);
      }
    },
    [hydrateFromRunDetail, pollForResult]
  );

  const run = useCallback(
    async (payload: RunPipelinePayload) => {
      const runToken = ++activeRunTokenRef.current;
      esRef.current?.close();
      esRef.current = null;
      if (pollRef.current) clearTimeout(pollRef.current);

      setError("");
      setSteps([]);
      setRawLog([]);
      setResult(null);
      setStreaming(true);
      stepTimers.current = {};
      stepDataMap.current = {};
      runStartedAtRef.current = Date.now();

      try {
        const runRes = await api.pipelines.run(payload);
        if (runToken !== activeRunTokenRef.current) return;
        const runId = runRes.runId;

        let sseUrl = `${API_BASE}/sse/pipeline/${runId}`;
        try {
          const tokenRes = await api.sse.token(runId);
          sseUrl = `${API_BASE}/sse/pipeline/${runId}?token=${encodeURIComponent(tokenRes.sseToken)}`;
        } catch {
          // fallback — will fail over cleanly to polling if auth error occurs
        }

        if (runToken !== activeRunTokenRef.current) return;
        const es = new EventSource(sseUrl);
        esRef.current = es;
        const seenEvents = new Set<string>();

        es.addEventListener("pipeline-update", (e: MessageEvent) => {
          if (runToken !== activeRunTokenRef.current) return;
          const evt: SSEEvent = JSON.parse(e.data as string);
          const customLog = (evt.data as { log?: string } | undefined)?.log;
          const dedupeKey = `${evt.stepName}:${evt.status}:${evt.timestamp}:${customLog ?? ""}`;
          if (seenEvents.has(dedupeKey)) return;
          seenEvents.add(dedupeKey);

          const ts = new Date(evt.timestamp).toLocaleTimeString();

          if (evt.stepName !== "pipeline") {
            if (evt.status === "STARTED") {
              if (!stepTimers.current[evt.stepName]) {
                stepTimers.current[evt.stepName] = new Date(evt.timestamp).getTime() || Date.now();
              }
              setSteps((prev) => {
                if (prev.find((s) => s.stepName === evt.stepName)) {
                  return prev.map((s) =>
                    s.stepName === evt.stepName && s.status !== "COMPLETED"
                      ? { ...s, status: evt.status, timestamp: evt.timestamp }
                      : s
                  );
                }
                return [...prev, { stepName: evt.stepName, status: evt.status, timestamp: evt.timestamp }];
              });
              if (customLog) {
                setRawLog((prev) => [...prev, `[${ts}] ${customLog}`]);
              } else {
                setRawLog((prev) => [...prev, `[${ts}] ${evt.stepName} → STARTED`]);
              }
            } else {
              const startedAtMs = stepTimers.current[evt.stepName];
              const evtMs = new Date(evt.timestamp).getTime();
              const latencyMs =
                startedAtMs && Number.isFinite(evtMs) ? Math.max(0, evtMs - startedAtMs) : undefined;
              if (evt.data !== undefined) {
                stepDataMap.current[evt.stepName] = evt.data;
              }
              const summary = summarizeStepData(evt.stepName, evt.data);
              setSteps((prev) => {
                const exists = prev.some((s) => s.stepName === evt.stepName);
                if (!exists) {
                  return [
                    ...prev,
                    { stepName: evt.stepName, status: evt.status, timestamp: evt.timestamp, latencyMs, summary, data: evt.data },
                  ];
                }
                return prev.map((s) =>
                  s.stepName === evt.stepName
                    ? { ...s, status: evt.status, timestamp: evt.timestamp, latencyMs: latencyMs ?? s.latencyMs, summary: summary ?? s.summary, data: evt.data ?? s.data }
                    : s
                );
              });
              setRawLog((prev) => [
                ...prev,
                `[${ts}] ${summary || `${evt.stepName} → ${evt.status}`}`,
              ]);
            }
          }

          if (evt.stepName === "pipeline" && evt.status === "COMPLETED") {
            const payloadData = evt.data as {
              decision?: string;
              ccepScore?: number;
              threshold?: number;
              executionMode?: string;
              isMockLLM?: boolean;
              llmResponse?: string;
              signalBreakdown?: Record<string, unknown>;
              liveHostTelemetry?: LiveHostTelemetry;
            } | undefined;

            setResult({
              runId,
              pipelineType: payload.pipelineType,
              ticketId: payload.ticketId,
              decision: payloadData?.decision ?? "AUTO_RESOLVE",
              ccepScore: payloadData?.ccepScore ?? 0,
              threshold: payloadData?.threshold,
              executionMode: payloadData?.executionMode,
              isMockLLM: payloadData?.isMockLLM ?? false,
              status: "COMPLETED",
              llmResponse: payloadData?.llmResponse,
              signalBreakdown: payloadData?.signalBreakdown,
              stepResults: { ...stepDataMap.current },
              liveHostTelemetry: payloadData?.liveHostTelemetry,
              totalDurationMs: Date.now() - runStartedAtRef.current,
            });
            setStreaming(false);
            es.close();
            esRef.current = null;

            // Quietly hydrate full DB details (stepLogs latencies, full context)
            api.pipelines
              .get(runId)
              .then((detail) => hydrateFromRunDetail(runId, detail, runToken))
              .catch(() => {});
            return;
          }

          if (evt.stepName === "pipeline" && evt.status === "FAILED") {
            const payloadData = evt.data as { error?: string } | undefined;
            setError(payloadData?.error || "Pipeline execution failed");
            setStreaming(false);
            es.close();
            esRef.current = null;
            return;
          }
        });

        es.onerror = () => {
          if (runToken !== activeRunTokenRef.current) return;
          es.close();
          esRef.current = null;
          pollForResult(runId, runToken);
        };
      } catch (err: unknown) {
        if (runToken !== activeRunTokenRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("401") || msg.includes("UNAUTHORIZED")) {
          setError("Your session has expired or you are not signed in. Please sign in at /login with admin credentials.");
        } else {
          setError(msg);
        }
        setStreaming(false);
      }
    },
    [hydrateFromRunDetail, pollForResult]
  );

  return { run, stop, loadRun, streaming, steps, rawLog, result, error };
}
