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
  SkillProgressPayload,
  SkillStepStatus,
  SkillTier,
} from "@/lib/skills/types";

// Aggregated, render-friendly state for a single skill run, built up
// from the stream of `data-skill-progress` events that arrive during
// execution. One entry per tool call id (== run id).

export type SkillRunStep = {
  id: string;
  title: string;
  status: SkillStepStatus;
  detail?: string;
  error?: string;
};

export type SkillRunStatus = "started" | "running" | "completed" | "failed";

export type SkillRunState = {
  runId: string;
  skillId: string;
  skillName: string;
  category: string;
  tier?: SkillTier;
  status: SkillRunStatus;
  // Steps in execution order. Plan steps are seeded with `pending` status
  // and updated as `step` events arrive; ad-hoc steps are appended.
  steps: SkillRunStep[];
  // The last log/info/error message, shown as a live status line.
  liveMessage?: string;
  error?: string;
  startedAt: number;
  endedAt?: number;
};

type SkillRunsContextValue = {
  runs: Map<string, SkillRunState>;
  ingest: (payload: SkillProgressPayload, runId: string) => void;
};

const SkillRunsContext = createContext<SkillRunsContextValue | null>(null);

function applyEvent(
  prev: SkillRunState | undefined,
  payload: SkillProgressPayload,
  runId: string
): SkillRunState {
  const base: SkillRunState = prev ?? {
    runId,
    skillId: payload.skillId,
    skillName: payload.skillName,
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
      const next: SkillRunStep = {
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

export function SkillRunsProvider({ children }: { children: ReactNode }) {
  const [runs, setRuns] = useState<Map<string, SkillRunState>>(new Map());

  const ingest = useCallback((payload: SkillProgressPayload, runId: string) => {
    setRuns((prev) => {
      const next = new Map(prev);
      next.set(runId, applyEvent(prev.get(runId), payload, runId));
      return next;
    });
  }, []);

  const value = useMemo<SkillRunsContextValue>(
    () => ({ runs, ingest }),
    [runs, ingest]
  );

  return (
    <SkillRunsContext.Provider value={value}>
      {children}
    </SkillRunsContext.Provider>
  );
}

export function useSkillRuns(): SkillRunsContextValue {
  const ctx = useContext(SkillRunsContext);
  if (!ctx) {
    throw new Error("useSkillRuns must be used within SkillRunsProvider");
  }
  return ctx;
}

export function useSkillRun(
  runId: string | undefined
): SkillRunState | undefined {
  const { runs } = useSkillRuns();
  if (!runId) {
    return undefined;
  }
  return runs.get(runId);
}
