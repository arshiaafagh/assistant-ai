import { CheckIcon, XIcon } from "lucide-react";
import type { Task } from "@/lib/db/schema";
import { cn } from "@/lib/utils";

export const TASK_STATUS_LABEL: Record<Task["status"], string> = {
  pending: "Pending",
  planning: "Planning",
  awaiting_approval: "Awaiting approval",
  running: "Running",
  paused: "Paused",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

type StatusInput = Task["status"] | "done" | "skipped";

type StatusBucket =
  | "pending"
  | "active"
  | "awaiting"
  | "completed"
  | "failed"
  | "cancelled";

function bucket(status: StatusInput): StatusBucket {
  if (status === "running" || status === "planning") {
    return "active";
  }
  if (status === "completed" || status === "done") {
    return "completed";
  }
  if (status === "failed") {
    return "failed";
  }
  if (status === "cancelled" || status === "skipped") {
    return "cancelled";
  }
  if (status === "awaiting_approval") {
    return "awaiting";
  }
  return "pending";
}

interface StatusMarkProps {
  status: StatusInput;
  size?: "sm" | "md";
  className?: string;
}

const SIZE = {
  sm: "size-2.5",
  md: "size-3.5",
} as const;

export function TaskStatusMark({
  status,
  size = "sm",
  className,
}: StatusMarkProps) {
  const b = bucket(status);

  if (b === "active") {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex items-center justify-center gap-[2px]",
          SIZE[size],
          className
        )}
      >
        <span className="thinking-dot size-[3px] rounded-full bg-foreground/80 [animation-delay:-0.32s]" />
        <span className="thinking-dot size-[3px] rounded-full bg-foreground/80 [animation-delay:-0.16s]" />
        <span className="thinking-dot size-[3px] rounded-full bg-foreground/80" />
      </span>
    );
  }
  if (b === "completed") {
    return (
      <CheckIcon
        aria-hidden="true"
        className={cn(SIZE[size], "stroke-[1.75] text-foreground", className)}
      />
    );
  }
  if (b === "failed") {
    return (
      <XIcon
        aria-hidden="true"
        className={cn(SIZE[size], "stroke-[1.75] text-destructive", className)}
      />
    );
  }
  if (b === "cancelled") {
    return (
      <XIcon
        aria-hidden="true"
        className={cn(
          SIZE[size],
          "stroke-[1.75] text-muted-foreground",
          className
        )}
      />
    );
  }
  if (b === "awaiting") {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex items-center justify-center",
          SIZE[size],
          className
        )}
      >
        <span className="size-1.5 rounded-[1px] border border-foreground" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex items-center justify-center",
        SIZE[size],
        className
      )}
    >
      <span className="size-1.5 rounded-full border border-muted-foreground/60" />
    </span>
  );
}
