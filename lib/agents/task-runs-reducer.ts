/**
 * Pure reducer for task run state. No React, no IO. Drives both the
 * server-rendered detail page hydration and the live SSE stream.
 *
 * Event kinds and payload shapes match what `lib/inngest/functions/runTask.ts`
 * publishes via `publishTaskEvent`.
 */

import {
  type PlanNode,
  type TaskPlan,
  toGenerations,
} from "@/lib/agents/plan-schema";
import type { Task, TaskEvent } from "@/lib/db/schema";

// ─── Types ─────────────────────────────────────────────────────────────────

export type TaskStepStatus =
  | "pending"
  | "running"
  | "done"
  | "failed"
  | "skipped"
  | "cancelled";

export interface TaskRunStepState {
  nodeId: string;
  kind: PlanNode["kind"];
  status: TaskStepStatus;
  title?: string;
  startedAt?: number;
  completedAt?: number;
  output?: unknown;
  error?: string;
}

export interface ApprovalGateState {
  nodeId: string;
  tier: string;
  rationale?: string;
  summary?: string;
  guardsNodeId?: string;
}

export interface TaskRunState {
  taskId: string;
  status: Task["status"];
  goal: string;
  plan: TaskPlan | null;
  steps: Record<string, TaskRunStepState>;
  generationOrder: string[][];
  approvalGate: ApprovalGateState | null;
  finalResult: unknown;
  error: string | null;
  costUsdMicros: number;
  tokensInput: number;
  tokensOutput: number;
  startedAt: number | null;
  completedAt: number | null;
  lastSeq: number;
}

export interface TaskRunInit {
  taskId: string;
  goal: string;
  status: Task["status"];
  plan: TaskPlan | null;
  costUsdMicros?: number;
  tokensInput?: number;
  tokensOutput?: number;
  startedAt?: number | null;
  completedAt?: number | null;
}

// ─── Init ─────────────────────────────────────────────────────────────────

export function initTaskRunState(init: TaskRunInit): TaskRunState {
  const { steps, generationOrder } = seedFromPlan(init.plan);
  return {
    taskId: init.taskId,
    status: init.status,
    goal: init.goal,
    plan: init.plan,
    steps,
    generationOrder,
    approvalGate: null,
    finalResult: null,
    error: null,
    costUsdMicros: init.costUsdMicros ?? 0,
    tokensInput: init.tokensInput ?? 0,
    tokensOutput: init.tokensOutput ?? 0,
    startedAt: init.startedAt ?? null,
    completedAt: init.completedAt ?? null,
    lastSeq: 0,
  };
}

function seedFromPlan(plan: TaskPlan | null): {
  steps: Record<string, TaskRunStepState>;
  generationOrder: string[][];
} {
  if (!plan) {
    return { steps: {}, generationOrder: [] };
  }
  const generations = toGenerations(plan);
  const steps: Record<string, TaskRunStepState> = {};
  const generationOrder: string[][] = [];
  for (const gen of generations) {
    generationOrder.push(gen.map((n) => n.id));
    for (const node of gen) {
      steps[node.id] = {
        nodeId: node.id,
        kind: node.kind,
        status: "pending",
        title: node.title,
      };
    }
  }
  return { steps, generationOrder };
}

// ─── Reducer ──────────────────────────────────────────────────────────────

export function applyTaskEvent(
  prev: TaskRunState,
  evt: TaskEvent
): TaskRunState {
  if (evt.seq <= prev.lastSeq) {
    return prev;
  }
  const next = handleEvent(prev, evt);
  return { ...next, lastSeq: evt.seq };
}

function handleEvent(prev: TaskRunState, evt: TaskEvent): TaskRunState {
  switch (evt.kind) {
    case "task-plan":
      return reduceTaskPlan(prev, evt.payload);
    case "task-status":
      return reduceTaskStatus(prev, evt.payload);
    case "task-step-started":
      return reduceStepStarted(prev, evt.payload);
    case "task-step-completed":
      return reduceStepCompleted(prev, evt.payload);
    case "task-completed":
      return reduceTaskCompleted(prev, evt.payload);
    case "task-failed":
      return reduceTaskFailed(prev, evt.payload);
    default:
      return prev;
  }
}

function reduceTaskPlan(prev: TaskRunState, payload: unknown): TaskRunState {
  const data = payload as { plan?: TaskPlan };
  if (!data?.plan) return prev;
  const { steps, generationOrder } = seedFromPlan(data.plan);
  // Preserve any step state that already arrived ahead of plan (rare —
  // events arrive in seq order — but defensive).
  const merged = { ...steps, ...prev.steps };
  return {
    ...prev,
    plan: data.plan,
    steps: merged,
    generationOrder,
    status: prev.status === "pending" ? "planning" : prev.status,
  };
}

function reduceTaskStatus(prev: TaskRunState, payload: unknown): TaskRunState {
  const data = payload as {
    status?: Task["status"];
    gate?: ApprovalGateState;
  };
  if (!data?.status) return prev;
  const next: TaskRunState = { ...prev, status: data.status };
  if (data.status === "awaiting_approval" && data.gate) {
    next.approvalGate = data.gate;
  } else {
    next.approvalGate = null;
  }
  if (data.status === "running" && prev.startedAt == null) {
    next.startedAt = Date.now();
  }
  return next;
}

function reduceStepStarted(prev: TaskRunState, payload: unknown): TaskRunState {
  const data = payload as { nodeId?: string; kind?: PlanNode["kind"]; title?: string };
  if (!data?.nodeId) return prev;
  const existing = prev.steps[data.nodeId];
  const updated: TaskRunStepState = {
    ...(existing ?? {
      nodeId: data.nodeId,
      kind: data.kind ?? "tool",
      status: "pending",
      title: data.title,
    }),
    status: "running",
    startedAt: Date.now(),
  };
  return { ...prev, steps: { ...prev.steps, [data.nodeId]: updated } };
}

function reduceStepCompleted(prev: TaskRunState, payload: unknown): TaskRunState {
  const data = payload as {
    nodeId?: string;
    status?: TaskStepStatus;
    output?: unknown;
    error?: string;
  };
  if (!data?.nodeId) return prev;
  const existing = prev.steps[data.nodeId];
  if (!existing) return prev;
  const status: TaskStepStatus = data.error
    ? data.status ?? "failed"
    : data.status ?? "done";
  const updated: TaskRunStepState = {
    ...existing,
    status,
    completedAt: Date.now(),
    output: data.output,
    error: data.error,
  };
  return { ...prev, steps: { ...prev.steps, [data.nodeId]: updated } };
}

function reduceTaskCompleted(prev: TaskRunState, payload: unknown): TaskRunState {
  const data = payload as { result?: unknown };
  return {
    ...prev,
    status: "completed",
    finalResult: data?.result ?? null,
    completedAt: Date.now(),
    approvalGate: null,
  };
}

function reduceTaskFailed(prev: TaskRunState, payload: unknown): TaskRunState {
  const data = payload as { reason?: string; message?: string };
  const reason = data?.reason ?? "unknown";
  // Reasons "cancelled" and "denied" map to a cancelled task; everything
  // else maps to failed.
  const status: Task["status"] =
    reason === "cancelled" || reason === "denied" ? "cancelled" : "failed";
  const error = data?.message ?? reason;
  return {
    ...prev,
    status,
    error,
    completedAt: Date.now(),
    approvalGate: null,
  };
}
