"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import type {
  ToolProgressPayload,
  ToolStepStatus,
  ToolTier,
} from "@/lib/tools/types";

// Aggregated, render-friendly state for a single tool run, built up
// from the stream of `data-tool-progress` events that arrive during
// execution. One entry per tool call id (== run id).

export type ToolRunStep = {
  id: string;
  title: string;
  status: ToolStepStatus;
  detail?: string;
  error?: string;
};

export type ToolRunStatus = "started" | "running" | "completed" | "failed";

export type ToolRunState = {
  runId: string;
  toolId: string;
  toolName: string;
  category: string;
  tier?: ToolTier;
  status: ToolRunStatus;
  // Steps in execution order. Plan steps are seeded with `pending` status
  // and updated as `step` events arrive; ad-hoc steps are appended.
  steps: ToolRunStep[];
  // The last log/info/error message, shown as a live status line.
  liveMessage?: string;
  error?: string;
  startedAt: number;
  endedAt?: number;
};

type ToolRunsContextValue = {
  runs: Map<string, ToolRunState>;
  ingest: (payload: ToolProgressPayload, runId: string) => void;
};

const ToolRunsContext = createContext<ToolRunsContextValue | null>(null);

function applyEvent(
  prev: ToolRunState | undefined,
  payload: ToolProgressPayload,
  runId: string
): ToolRunState {
  const base: ToolRunState = prev ?? {
    runId,
    toolId: payload.toolId,
    toolName: payload.toolName,
    category: payload.category,
    status: "started",
    steps: [],
    startedAt: payload.timestamp,
  };

  const event = payload.event;

  switch (event.kind) {
    case "started":
      return {
        ...base,
        tier: event.tier,
        status: "running",
        steps: event.plan
          ? event.plan.map((p) => ({
              id: p.id,
              title: p.title,
              status: "pending" as const,
            }))
          : base.steps,
      };

    case "plan":
      return {
        ...base,
        status: "running",
        steps: event.steps.map((p) => {
          const existing = base.steps.find((s) => s.id === p.id);
          return existing ?? { id: p.id, title: p.title, status: "pending" };
        }),
      };

    case "step": {
      const existingIdx = base.steps.findIndex((s) => s.id === event.id);
      const next: ToolRunStep = {
        id: event.id,
        title: event.title,
        status: event.status,
        detail: event.detail,
        error: event.error,
      };
      const steps =
        existingIdx >= 0
          ? base.steps.map((s, i) => (i === existingIdx ? next : s))
          : [...base.steps, next];
      return {
        ...base,
        status: event.status === "failed" ? "running" : "running",
        steps,
        liveMessage: event.detail ?? event.title,
      };
    }

    case "log":
      return {
        ...base,
        liveMessage: event.message,
      };

    case "completed":
      return {
        ...base,
        status: "completed",
        liveMessage: undefined,
        endedAt: payload.timestamp,
      };

    case "failed":
      return {
        ...base,
        status: "failed",
        error: event.error,
        liveMessage: event.error,
        endedAt: payload.timestamp,
      };

    case "artifact":
      return base;

    default:
      return base;
  }
}

export function ToolRunsProvider({ children }: { children: ReactNode }) {
  const [runs, setRuns] = useState<Map<string, ToolRunState>>(new Map());

  const ingest = useCallback((payload: ToolProgressPayload, runId: string) => {
    setRuns((prev) => {
      const next = new Map(prev);
      next.set(runId, applyEvent(prev.get(runId), payload, runId));
      return next;
    });
  }, []);

  const value = useMemo<ToolRunsContextValue>(
    () => ({ runs, ingest }),
    [runs, ingest]
  );

  return (
    <ToolRunsContext.Provider value={value}>
      {children}
    </ToolRunsContext.Provider>
  );
}

export function useToolRuns(): ToolRunsContextValue {
  const ctx = useContext(ToolRunsContext);
  if (!ctx) {
    throw new Error("useToolRuns must be used within ToolRunsProvider");
  }
  return ctx;
}

export function useToolRun(
  runId: string | undefined
): ToolRunState | undefined {
  const { runs } = useToolRuns();
  if (!runId) {
    return undefined;
  }
  return runs.get(runId);
}
