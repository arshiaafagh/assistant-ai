"use client";

import {
  BotIcon,
  CheckIcon,
  CircleDashedIcon,
  CombineIcon,
  LoaderIcon,
  ShieldAlertIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useTaskRun } from "@/hooks/use-task-run";
import type {
  TaskRunInit,
  TaskRunState,
  TaskRunStepState,
} from "@/lib/agents/task-runs-reducer";
import type { PlanNode } from "@/lib/agents/plan-schema";
import { cn } from "@/lib/utils";

export type TaskRunMode = "inline" | "page";

export interface TaskRunProps {
  taskId: string;
  initial?: TaskRunInit;
  mode?: TaskRunMode;
  className?: string;
}

const STATUS_LABEL: Record<string, string> = {
  pending: "Pending",
  planning: "Planning",
  awaiting_approval: "Awaiting approval",
  running: "Running",
  paused: "Paused",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

const STATUS_TONE: Record<
  string,
  "neutral" | "info" | "warn" | "success" | "danger"
> = {
  pending: "neutral",
  planning: "info",
  awaiting_approval: "warn",
  running: "info",
  paused: "neutral",
  completed: "success",
  failed: "danger",
  cancelled: "danger",
};

function StatusPill({ status }: { status: string }) {
  const tone = STATUS_TONE[status] ?? "neutral";
  const cls = {
    neutral: "bg-muted text-muted-foreground",
    info: "bg-blue-500/15 text-blue-600 dark:text-blue-400",
    warn: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    success: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
    danger: "bg-rose-500/15 text-rose-700 dark:text-rose-400",
  }[tone];
  return (
    <Badge
      className={cn(
        "rounded-full font-medium text-[11px] uppercase tracking-wide",
        cls
      )}
      data-testid={`task-status-pill-${status}`}
      variant="outline"
    >
      {STATUS_LABEL[status] ?? status}
    </Badge>
  );
}

function StepIcon({
  kind,
  status,
}: {
  kind: PlanNode["kind"];
  status: TaskRunStepState["status"];
}) {
  if (status === "running") {
    return <LoaderIcon className="size-3.5 animate-spin text-blue-500" />;
  }
  if (status === "done") {
    return <CheckIcon className="size-3.5 text-emerald-500" />;
  }
  if (status === "failed") {
    return <XIcon className="size-3.5 text-rose-500" />;
  }
  if (status === "cancelled" || status === "skipped") {
    return <XIcon className="size-3.5 text-muted-foreground" />;
  }
  if (kind === "tool") return <WrenchIcon className="size-3.5 text-muted-foreground" />;
  if (kind === "subagent") return <BotIcon className="size-3.5 text-muted-foreground" />;
  if (kind === "approval-gate")
    return <ShieldAlertIcon className="size-3.5 text-amber-500" />;
  if (kind === "synthesize")
    return <CombineIcon className="size-3.5 text-muted-foreground" />;
  return <CircleDashedIcon className="size-3.5 text-muted-foreground" />;
}

function formatMicros(micros: number): string {
  if (micros === 0) return "$0.00";
  return `$${(micros / 1_000_000).toFixed(4)}`;
}

function formatDuration(state: TaskRunState): string {
  const start = state.startedAt;
  if (!start) return "—";
  const end = state.completedAt ?? Date.now();
  const ms = Math.max(0, end - start);
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

function ConnectionDot({
  isConnected,
  lastError,
}: {
  isConnected: boolean;
  lastError: string | null;
}) {
  const cls = lastError
    ? "bg-rose-500"
    : isConnected
      ? "bg-emerald-500"
      : "bg-amber-500";
  const label = lastError
    ? "Disconnected"
    : isConnected
      ? "Live"
      : "Reconnecting…";
  return (
    <div
      aria-label={`Stream: ${label}`}
      className="flex items-center gap-1.5 text-muted-foreground text-xs"
      data-testid="task-stream-status"
    >
      <span className={cn("inline-block size-1.5 rounded-full", cls)} />
      <span>{label}</span>
    </div>
  );
}

function ApprovalCard({
  state,
  onApprove,
  onDeny,
}: {
  state: TaskRunState;
  onApprove: () => Promise<void>;
  onDeny: () => Promise<void>;
}) {
  const gate = state.approvalGate;
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  if (!gate) return null;
  return (
    <div
      className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-4"
      data-testid="task-approval-card"
    >
      <div className="mb-2 flex items-center gap-2">
        <ShieldAlertIcon className="size-4 text-amber-500" />
        <h4 className="font-medium text-sm">Approval required</h4>
        <Badge className="ml-auto rounded-full text-[11px]" variant="outline">
          tier: {gate.tier}
        </Badge>
      </div>
      {gate.summary && (
        <p className="mb-1 text-foreground text-sm">{gate.summary}</p>
      )}
      {gate.rationale && (
        <p className="mb-3 text-muted-foreground text-xs">{gate.rationale}</p>
      )}
      <div className="flex gap-2">
        <Button
          data-testid="task-approve-btn"
          disabled={busy != null}
          onClick={async () => {
            setBusy("approve");
            try {
              await onApprove();
            } finally {
              setBusy(null);
            }
          }}
          size="sm"
        >
          {busy === "approve" ? "Approving…" : "Approve"}
        </Button>
        <Button
          data-testid="task-deny-btn"
          disabled={busy != null}
          onClick={async () => {
            setBusy("deny");
            try {
              await onDeny();
            } finally {
              setBusy(null);
            }
          }}
          size="sm"
          variant="outline"
        >
          {busy === "deny" ? "Denying…" : "Deny"}
        </Button>
      </div>
    </div>
  );
}

function StepCard({ step }: { step: TaskRunStepState }) {
  return (
    <div
      className={cn(
        "flex min-w-[180px] flex-1 items-start gap-2 rounded-md border bg-card px-3 py-2",
        step.status === "running" && "border-blue-500/40",
        step.status === "done" && "border-emerald-500/30",
        step.status === "failed" && "border-rose-500/40",
        (step.status === "cancelled" || step.status === "skipped") &&
          "opacity-60"
      )}
      data-step-id={step.nodeId}
      data-step-status={step.status}
      data-testid={`task-step-${step.nodeId}`}
    >
      <div className="mt-0.5">
        <StepIcon kind={step.kind} status={step.status} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium text-foreground text-sm">
          {step.title ?? step.nodeId}
        </div>
        <div className="text-muted-foreground text-xs">
          <span className="capitalize">{step.kind}</span>
          <span> · </span>
          <span>{step.status}</span>
        </div>
        {step.error && (
          <div
            className="mt-1 line-clamp-2 break-words text-rose-600 text-xs dark:text-rose-400"
            title={step.error}
          >
            {step.error}
          </div>
        )}
      </div>
    </div>
  );
}

function PlanDag({ state }: { state: TaskRunState }) {
  if (state.generationOrder.length === 0) {
    return (
      <div
        className="rounded-md border border-dashed bg-muted/30 px-3 py-4 text-center text-muted-foreground text-xs"
        data-testid="task-plan-empty"
      >
        Plan not yet generated.
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid="task-plan-dag">
      {state.generationOrder.map((generation, gi) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: generation order is stable for the lifetime of a plan
          key={`gen-${gi}`}
          className="flex flex-col gap-2 sm:flex-row"
          data-testid={`task-plan-gen-${gi}`}
        >
          {generation.map((nodeId) => {
            const step = state.steps[nodeId];
            if (!step) return null;
            return <StepCard key={nodeId} step={step} />;
          })}
        </div>
      ))}
    </div>
  );
}

function FinalResult({ state }: { state: TaskRunState }) {
  if (state.status !== "completed") return null;
  const result = state.finalResult;
  if (result == null) return null;
  const isString = typeof result === "string";
  return (
    <div
      className="rounded-md border bg-card p-3"
      data-testid="task-final-result"
    >
      <div className="mb-2 font-medium text-muted-foreground text-xs uppercase tracking-wide">
        Result
      </div>
      {isString ? (
        <p className="whitespace-pre-wrap text-foreground text-sm">{result}</p>
      ) : (
        <pre className="overflow-x-auto rounded bg-muted/50 p-2 text-xs">
          {JSON.stringify(result, null, 2)}
        </pre>
      )}
    </div>
  );
}

function FailureBlock({ state }: { state: TaskRunState }) {
  if (state.status !== "failed" && state.status !== "cancelled") return null;
  return (
    <div
      className="rounded-md border border-rose-500/30 bg-rose-500/5 p-3"
      data-testid="task-failure-block"
    >
      <div className="mb-1 font-medium text-rose-700 text-xs uppercase tracking-wide dark:text-rose-400">
        {state.status === "cancelled" ? "Cancelled" : "Failed"}
      </div>
      <p className="text-foreground text-sm">{state.error ?? "(no message)"}</p>
    </div>
  );
}

const IN_FLIGHT_STATUSES = new Set([
  "pending",
  "planning",
  "running",
  "awaiting_approval",
]);

export function TaskRun({
  taskId,
  initial,
  mode = "page",
  className,
}: TaskRunProps) {
  const { state, isConnected, lastError, retry, approve, deny, cancel } =
    useTaskRun(taskId, initial);
  const [cancelling, setCancelling] = useState(false);

  if (!state) {
    return (
      <div
        className={cn(
          "rounded-lg border bg-card p-4 text-muted-foreground text-sm",
          className
        )}
        data-testid="task-run-loading"
      >
        Loading task…
      </div>
    );
  }

  const inFlight = IN_FLIGHT_STATUSES.has(state.status);
  const isPage = mode === "page";

  return (
    <section
      aria-label={`Task ${taskId}`}
      className={cn(
        "flex flex-col gap-3 rounded-lg border bg-card p-4",
        isPage ? "" : "text-sm",
        className
      )}
      data-task-id={taskId}
      data-testid="task-run"
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusPill status={state.status} />
        <h3
          className={cn(
            "min-w-0 flex-1 truncate font-medium",
            isPage ? "text-base" : "text-sm"
          )}
          title={state.goal}
        >
          {state.goal || `Task ${taskId.slice(0, 8)}`}
        </h3>
        <div className="flex items-center gap-3 text-muted-foreground text-xs">
          <span data-testid="task-cost">{formatMicros(state.costUsdMicros)}</span>
          <span data-testid="task-duration">{formatDuration(state)}</span>
          <ConnectionDot isConnected={isConnected} lastError={lastError} />
        </div>
      </header>

      <ApprovalCard onApprove={approve} onDeny={deny} state={state} />

      <PlanDag state={state} />

      <FinalResult state={state} />
      <FailureBlock state={state} />

      <footer className="flex items-center justify-end gap-2">
        {lastError && (
          <Button
            data-testid="task-reconnect-btn"
            onClick={() => retry()}
            size="sm"
            variant="outline"
          >
            Reconnect
          </Button>
        )}
        {inFlight && (
          <Button
            data-testid="task-cancel-btn"
            disabled={cancelling}
            onClick={async () => {
              setCancelling(true);
              try {
                await cancel();
              } finally {
                setCancelling(false);
              }
            }}
            size="sm"
            variant="outline"
          >
            {cancelling ? "Cancelling…" : "Cancel"}
          </Button>
        )}
      </footer>
    </section>
  );
}
