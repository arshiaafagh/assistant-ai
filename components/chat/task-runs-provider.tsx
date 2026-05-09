"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import {
  applyTaskEvent,
  initTaskRunState,
  type TaskRunInit,
  type TaskRunState,
} from "@/lib/agents/task-runs-reducer";
import type { TaskEvent } from "@/lib/db/schema";

interface TaskRunsContextValue {
  state: Map<string, TaskRunState>;
  init: (init: TaskRunInit) => void;
  ingest: (taskId: string, evt: TaskEvent) => void;
}

const TaskRunsContext = createContext<TaskRunsContextValue | null>(null);

export function TaskRunsProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Map<string, TaskRunState>>(new Map());

  const init = useCallback((initArgs: TaskRunInit) => {
    setState((prev) => {
      const existing = prev.get(initArgs.taskId);
      // Don't clobber existing live state — re-initing on remount is a no-op
      // unless the task is unknown to us.
      if (existing) return prev;
      const next = new Map(prev);
      next.set(initArgs.taskId, initTaskRunState(initArgs));
      return next;
    });
  }, []);

  const ingest = useCallback((taskId: string, evt: TaskEvent) => {
    setState((prev) => {
      const existing = prev.get(taskId);
      if (!existing) return prev; // ingest before init: caller should init first
      const updated = applyTaskEvent(existing, evt);
      if (updated === existing) return prev;
      const next = new Map(prev);
      next.set(taskId, updated);
      return next;
    });
  }, []);

  const value = useMemo<TaskRunsContextValue>(
    () => ({ state, init, ingest }),
    [state, init, ingest]
  );

  return (
    <TaskRunsContext.Provider value={value}>
      {children}
    </TaskRunsContext.Provider>
  );
}

export function useTaskRunsContext(): TaskRunsContextValue {
  const ctx = useContext(TaskRunsContext);
  if (!ctx) {
    throw new Error(
      "useTaskRunsContext must be used within a TaskRunsProvider"
    );
  }
  return ctx;
}

export function useTaskRunState(taskId: string): TaskRunState | undefined {
  const { state } = useTaskRunsContext();
  return state.get(taskId);
}
