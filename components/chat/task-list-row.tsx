import Link from "next/link";
import type { Task } from "@/lib/db/schema";
import { TASK_STATUS_LABEL, TaskStatusMark } from "./task-status-mark";

function formatRelative(d: Date | string | null): string {
  if (!d) {
    return "—";
  }
  const date = typeof d === "string" ? new Date(d) : d;
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

function formatCost(micros: number | null | undefined): string {
  if (!micros) {
    return "$0.00";
  }
  const usd = micros / 1_000_000;
  if (usd < 0.01) {
    return `$${usd.toFixed(4)}`;
  }
  return `$${usd.toFixed(2)}`;
}

function formatTime(d: Date | string | null): string {
  if (!d) {
    return "";
  }
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

interface TaskListRowProps {
  task: Task;
}

export function TaskListRow({ task }: TaskListRowProps) {
  const statusLabel = TASK_STATUS_LABEL[task.status] ?? task.status;
  const tokensTotal = (task.tokensInput ?? 0) + (task.tokensOutput ?? 0);

  return (
    <li className="group relative -mx-3" data-testid={`task-row-${task.id}`}>
      <Link
        className="flex items-center gap-4 rounded-md px-3 py-3 transition-colors duration-100 hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.04] focus-visible:outline-none"
        href={`/tasks/${task.id}`}
      >
        <span className="flex w-20 shrink-0 items-center gap-2">
          <TaskStatusMark status={task.status} />
          <span className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
            {statusLabel}
          </span>
        </span>

        <span
          className="min-w-0 flex-1 truncate text-[14px] leading-tight text-foreground"
          title={task.goal}
        >
          {task.goal}
        </span>

        <span className="hidden shrink-0 items-center gap-4 text-[12px] tabular-nums text-muted-foreground sm:flex">
          {tokensTotal > 0 && (
            <span className="font-mono">
              {tokensTotal.toLocaleString()} tok
            </span>
          )}
          <span className="font-mono">{formatCost(task.costUsdMicros)}</span>
        </span>

        <span
          className="w-10 shrink-0 text-right font-mono text-[12px] tabular-nums text-muted-foreground"
          title={formatTime(task.createdAt)}
        >
          {formatRelative(task.createdAt)}
        </span>
      </Link>
    </li>
  );
}
