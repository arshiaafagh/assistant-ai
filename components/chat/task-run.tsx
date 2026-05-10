"use client";

import { useTaskRun } from "@/hooks/use-task-run";
import type { TaskRunInit, TaskRunState } from "@/lib/agents/task-runs-reducer";
import { cn } from "@/lib/utils";
import { TaskRail } from "./task-rail";
import { TASK_STATUS_LABEL, TaskStatusMark } from "./task-status-mark";
import { TaskTimeline } from "./task-timeline";

export type TaskRunMode = "inline" | "page";

export interface TaskRunProps {
  taskId: string;
  initial?: TaskRunInit;
  mode?: TaskRunMode;
  className?: string;
}

function formatDurationShort(state: TaskRunState): string {
  const start = state.startedAt;
  if (!start) {
    return "—";
  }
  const end = state.completedAt ?? Date.now();
  const ms = Math.max(0, end - start);
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

function FinalResult({ state }: { state: TaskRunState }) {
  if (state.status !== "completed") {
    return null;
  }
  const result = state.finalResult;
  if (result == null) {
    return null;
  }
  const isString = typeof result === "string";

  return (
    <section
      aria-label="Task result"
      className="mt-8"
      data-testid="task-final-result"
    >
      <div className="mb-3 flex items-center gap-2 text-[10.5px] uppercase tracking-[0.08em] text-muted-foreground">
        <span className="h-px w-6 bg-border" />
        Result
      </div>
      {isString ? (
        <div className="whitespace-pre-wrap text-[14px] leading-relaxed text-foreground">
          {result as string}
        </div>
      ) : (
        <pre className="overflow-x-auto rounded-md border border-border bg-card p-4 font-mono text-[12px] leading-relaxed text-foreground">
          {JSON.stringify(result, null, 2)}
        </pre>
      )}
    </section>
  );
}

function FailureBlock({ state }: { state: TaskRunState }) {
  if (state.status !== "failed" && state.status !== "cancelled") {
    return null;
  }
  const isCancelled = state.status === "cancelled";
  return (
    <section
      aria-label={isCancelled ? "Task cancelled" : "Task failed"}
      className="mt-8"
      data-testid="task-failure-block"
    >
      <div className="mb-3 flex items-center gap-2 text-[10.5px] uppercase tracking-[0.08em] text-destructive">
        <span className="h-px w-6 bg-destructive/40" />
        {isCancelled ? "Cancelled" : "Failed"}
      </div>
      <p className="text-[14px] leading-relaxed text-foreground">
        {state.error ?? "(no message)"}
      </p>
    </section>
  );
}

function InlineCard({ state }: { state: TaskRunState }) {
  return (
    <div
      className="flex flex-col gap-3 rounded-md border border-border bg-card p-4"
      data-task-id={state.taskId}
      data-testid="task-run"
    >
      <header className="flex items-center gap-2">
        <TaskStatusMark size="sm" status={state.status} />
        <span className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
          {TASK_STATUS_LABEL[state.status] ?? state.status}
        </span>
        <span className="ml-auto font-mono text-[11px] tabular-nums text-muted-foreground">
          {formatDurationShort(state)}
        </span>
      </header>
      <p
        className="text-[13.5px] leading-relaxed text-foreground line-clamp-2"
        title={state.goal}
      >
        {state.goal}
      </p>
      <TaskTimeline state={state} />
    </div>
  );
}

export function TaskRun({
  taskId,
  initial,
  mode = "page",
  className,
}: TaskRunProps) {
  const { state, isConnected, lastError, retry, approve, deny, cancel } =
    useTaskRun(taskId, initial);

  if (!state) {
    return (
      <div
        className={cn(
          "rounded-md border border-border bg-card p-4 text-[13px] text-muted-foreground",
          className
        )}
        data-testid="task-run-loading"
      >
        Loading task…
      </div>
    );
  }

  if (mode === "inline") {
    return <InlineCard state={state} />;
  }

  return (
    <section
      aria-label={`Task ${taskId}`}
      className={cn("flex flex-col", className)}
      data-task-id={taskId}
      data-testid="task-run"
    >
      <header className="mb-8 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <TaskStatusMark size="sm" status={state.status} />
          <span
            className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground"
            data-testid={`task-status-pill-${state.status}`}
          >
            {TASK_STATUS_LABEL[state.status] ?? state.status}
          </span>
          <span className="text-border">·</span>
          <span className="font-mono text-[11px] text-muted-foreground/80">
            {taskId.slice(0, 8)}
          </span>
        </div>
        <h1
          className="max-w-2xl text-[22px] font-medium leading-snug tracking-[-0.015em] text-foreground"
          title={state.goal}
        >
          {state.goal || `Task ${taskId.slice(0, 8)}`}
        </h1>
      </header>

      <div className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <div className="mb-4 flex items-center gap-2 text-[10.5px] uppercase tracking-[0.08em] text-muted-foreground">
            <span className="h-px w-6 bg-border" />
            Plan
          </div>
          <TaskTimeline state={state} />
          <FinalResult state={state} />
          <FailureBlock state={state} />
        </div>

        <aside className="lg:sticky lg:top-8 lg:self-start">
          <TaskRail
            isConnected={isConnected}
            lastError={lastError}
            onApprove={approve}
            onCancel={cancel}
            onDeny={deny}
            onRetry={retry}
            state={state}
          />
        </aside>
      </div>
    </section>
  );
}
