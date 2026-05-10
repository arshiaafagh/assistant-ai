"use client";

import { ShieldAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { TaskRunState } from "@/lib/agents/task-runs-reducer";
import { cn } from "@/lib/utils";
import { TASK_STATUS_LABEL, TaskStatusMark } from "./task-status-mark";

const IN_FLIGHT = new Set([
  "pending",
  "planning",
  "running",
  "awaiting_approval",
]);

function formatMicros(micros: number): string {
  if (micros === 0) {
    return "$0.00";
  }
  const usd = micros / 1_000_000;
  if (usd < 0.01) {
    return `$${usd.toFixed(4)}`;
  }
  return `$${usd.toFixed(2)}`;
}

function formatDuration(state: TaskRunState): string {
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
  if (minutes < 60) {
    return `${minutes}m ${seconds % 60}s`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function CompletionCloser({ state }: { state: TaskRunState }) {
  const [showItalic, setShowItalic] = useState(false);
  const status = state.status;
  const isCompleted = status === "completed";

  useEffect(() => {
    if (!isCompleted) {
      return;
    }
    setShowItalic(true);
    const t = setTimeout(() => setShowItalic(false), 2400);
    return () => clearTimeout(t);
  }, [isCompleted]);

  if (!isCompleted) {
    return null;
  }

  return (
    <div aria-live="polite" className="relative h-[44px] overflow-hidden">
      <p
        className={cn(
          "absolute inset-0 text-[26px] italic leading-none tracking-[-0.02em] text-foreground transition-all duration-500",
          showItalic ? "translate-y-0 opacity-100" : "-translate-y-1 opacity-0"
        )}
        style={{
          fontFamily: "var(--font-instrument), ui-serif, Georgia, serif",
        }}
      >
        Done.
      </p>
      <p
        className={cn(
          "absolute inset-0 flex items-center text-[13px] text-muted-foreground transition-opacity duration-500",
          showItalic ? "opacity-0" : "opacity-100"
        )}
      >
        Completed in {formatDuration(state)}
      </p>
    </div>
  );
}

function ConnectionLine({
  isConnected,
  lastError,
}: {
  isConnected: boolean;
  lastError: string | null;
}) {
  const label = lastError
    ? "Disconnected"
    : isConnected
      ? "Live"
      : "Reconnecting";
  const dotCls = lastError
    ? "bg-destructive"
    : isConnected
      ? "bg-foreground/80"
      : "bg-muted-foreground/60";
  const animate = !isConnected && !lastError ? "thinking-dot" : "";
  return (
    <span
      className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground"
      data-testid="task-stream-status"
    >
      <span
        aria-hidden="true"
        className={cn("inline-block size-1.5 rounded-full", dotCls, animate)}
      />
      <span>{label}</span>
    </span>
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
  if (!gate) {
    return null;
  }

  return (
    <div
      className="rounded-md border border-border bg-card p-4"
      data-testid="task-approval-card"
    >
      <div className="mb-2 flex items-center gap-1.5 text-[11px] uppercase tracking-[0.08em] text-foreground">
        <ShieldAlertIcon className="size-3.5 stroke-[1.5]" />
        Approval required
      </div>
      {gate.summary && (
        <p className="mb-1 text-[13px] leading-relaxed text-foreground">
          {gate.summary}
        </p>
      )}
      {gate.rationale && (
        <p className="mb-3 text-[12px] leading-relaxed text-muted-foreground">
          {gate.rationale}
        </p>
      )}
      <div className="mb-3 font-mono text-[11px] text-muted-foreground">
        tier · {gate.tier}
      </div>
      <div className="flex gap-2">
        <Button
          className="h-8 px-3 text-[11px] uppercase tracking-[0.08em]"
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
          {busy === "approve" ? "Approving" : "Approve"}
        </Button>
        <Button
          className="h-8 px-3 text-[11px] uppercase tracking-[0.08em]"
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
          {busy === "deny" ? "Denying" : "Deny"}
        </Button>
      </div>
    </div>
  );
}

function MetricRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <span className="text-[10.5px] uppercase tracking-[0.08em] text-muted-foreground">
        {label}
      </span>
      <span className="min-w-0 truncate text-right text-[12.5px] text-foreground">
        {children}
      </span>
    </div>
  );
}

interface TaskRailProps {
  state: TaskRunState;
  isConnected: boolean;
  lastError: string | null;
  onApprove: () => Promise<void>;
  onDeny: () => Promise<void>;
  onCancel: () => Promise<void>;
  onRetry: () => void;
}

export function TaskRail({
  state,
  isConnected,
  lastError,
  onApprove,
  onDeny,
  onCancel,
  onRetry,
}: TaskRailProps) {
  const [cancelling, setCancelling] = useState(false);
  const inFlight = IN_FLIGHT.has(state.status);
  const tokensTotal = state.tokensInput + state.tokensOutput;

  return (
    <div className="flex flex-col gap-5">
      <CompletionCloser state={state} />

      <div className="flex flex-col">
        <MetricRow label="Status">
          <span className="inline-flex items-center gap-1.5">
            <TaskStatusMark size="sm" status={state.status} />
            <span>{TASK_STATUS_LABEL[state.status] ?? state.status}</span>
          </span>
        </MetricRow>
        <div className="h-px w-full bg-border" />
        <MetricRow label="Duration">
          <span className="font-mono tabular-nums" data-testid="task-duration">
            {formatDuration(state)}
          </span>
        </MetricRow>
        <div className="h-px w-full bg-border" />
        <MetricRow label="Cost">
          <span className="font-mono tabular-nums" data-testid="task-cost">
            {formatMicros(state.costUsdMicros)}
          </span>
        </MetricRow>
        <div className="h-px w-full bg-border" />
        <MetricRow label="Tokens">
          <span className="font-mono tabular-nums">
            {tokensTotal > 0
              ? `${state.tokensInput.toLocaleString()} in · ${state.tokensOutput.toLocaleString()} out`
              : "—"}
          </span>
        </MetricRow>
        <div className="h-px w-full bg-border" />
        <MetricRow label="Stream">
          <ConnectionLine isConnected={isConnected} lastError={lastError} />
        </MetricRow>
      </div>

      <ApprovalCard onApprove={onApprove} onDeny={onDeny} state={state} />

      {(inFlight || lastError) && (
        <div className="flex flex-col gap-2">
          {lastError && (
            <Button
              className="h-9 justify-start px-3 text-[12px]"
              data-testid="task-reconnect-btn"
              onClick={onRetry}
              size="sm"
              variant="outline"
            >
              Reconnect
            </Button>
          )}
          {inFlight && (
            <Button
              className="h-9 justify-start px-3 text-[12px]"
              data-testid="task-cancel-btn"
              disabled={cancelling}
              onClick={async () => {
                setCancelling(true);
                try {
                  await onCancel();
                } finally {
                  setCancelling(false);
                }
              }}
              size="sm"
              variant="outline"
            >
              {cancelling ? "Cancelling" : "Cancel task"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
