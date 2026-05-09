"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useTaskRunsContext } from "@/components/chat/task-runs-provider";
import type { TaskRunInit, TaskRunState } from "@/lib/agents/task-runs-reducer";
import type { TaskEvent } from "@/lib/db/schema";
import { TaskStreamClient } from "@/lib/streaming/task-stream-client";

export interface UseTaskRunResult {
  state: TaskRunState | undefined;
  isConnected: boolean;
  lastError: string | null;
  retry: () => void;
  approve: () => Promise<void>;
  deny: () => Promise<void>;
  cancel: () => Promise<void>;
}

declare global {
  interface Window {
    __TASK_STREAM_DEBUG?: Record<string, TaskStreamClient>;
  }
}

export function useTaskRun(
  taskId: string,
  initial?: TaskRunInit
): UseTaskRunResult {
  const { state, init, ingest } = useTaskRunsContext();
  const [isConnected, setIsConnected] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const clientRef = useRef<TaskStreamClient | null>(null);

  // Hydrate provider with the server-fetched task on mount.
  useEffect(() => {
    if (initial) init(initial);
  }, [initial, init]);

  // Open the SSE stream.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const existing = state.get(taskId);
    const client = new TaskStreamClient({
      taskId,
      initialSeq: existing?.lastSeq ?? 0,
      onEvent: (evt) => {
        // SSE wire envelope: `data: {kind, payload}`. We synthesize a
        // TaskEvent (matching the durable ledger shape) so the same
        // reducer path serves both initial DB hydration and live SSE.
        const env = evt.data as { kind?: string; payload?: unknown } | null;
        if (!env || typeof env !== "object" || !env.kind) return;
        const taskEvt: TaskEvent = {
          id: `seq-${evt.id}`,
          taskId,
          seq: evt.id,
          kind: env.kind,
          payload: env.payload,
          createdAt: new Date(),
        } as TaskEvent;
        ingest(taskId, taskEvt);
      },
      onState: (s) => {
        setIsConnected(s.isConnected);
        setLastError(s.lastError);
      },
    });
    clientRef.current = client;
    client.start();

    if (process.env.NODE_ENV !== "production") {
      window.__TASK_STREAM_DEBUG = window.__TASK_STREAM_DEBUG ?? {};
      window.__TASK_STREAM_DEBUG[taskId] = client;
    }

    return () => {
      client.stop();
      clientRef.current = null;
      if (window.__TASK_STREAM_DEBUG) {
        delete window.__TASK_STREAM_DEBUG[taskId];
      }
    };
    // We intentionally do NOT depend on `state` — that would re-create the
    // client on every reducer update. Initial seq is read once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, ingest]);

  const retry = useCallback(() => {
    clientRef.current?.retry();
  }, []);

  const post = useCallback(
    async (path: string, body?: unknown): Promise<void> => {
      const res = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body == null ? undefined : JSON.stringify(body),
      });
      if (!res.ok) {
        const msg = `${res.status} ${res.statusText}`;
        toast.error(`Request failed: ${msg}`);
        throw new Error(msg);
      }
    },
    []
  );

  const approve = useCallback(
    () => post(`/api/tasks/${taskId}/approve`, { approved: true }),
    [post, taskId]
  );
  const deny = useCallback(
    () => post(`/api/tasks/${taskId}/approve`, { approved: false }),
    [post, taskId]
  );
  const cancel = useCallback(
    () => post(`/api/tasks/${taskId}/cancel`),
    [post, taskId]
  );

  return {
    state: state.get(taskId),
    isConnected,
    lastError,
    retry,
    approve,
    deny,
    cancel,
  };
}

