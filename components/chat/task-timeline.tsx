"use client";

import {
  BotIcon,
  ChevronRightIcon,
  CombineIcon,
  ShieldAlertIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { PlanNode } from "@/lib/agents/plan-schema";
import type {
  TaskRunState,
  TaskRunStepState,
} from "@/lib/agents/task-runs-reducer";
import { cn } from "@/lib/utils";
import { TaskStatusMark } from "./task-status-mark";

const KIND_LABEL: Record<PlanNode["kind"], string> = {
  tool: "tool",
  subagent: "subagent",
  "approval-gate": "approval",
  synthesize: "synthesize",
};

function KindIcon({ kind }: { kind: PlanNode["kind"] }) {
  const cls = "size-[13px] shrink-0 stroke-[1.5] text-muted-foreground";
  if (kind === "tool") {
    return <WrenchIcon className={cls} />;
  }
  if (kind === "subagent") {
    return <BotIcon className={cls} />;
  }
  if (kind === "approval-gate") {
    return <ShieldAlertIcon className={cls} />;
  }
  return <CombineIcon className={cls} />;
}

function formatStepDuration(step: TaskRunStepState): string | null {
  if (!step.startedAt) {
    return null;
  }
  const end = step.completedAt ?? Date.now();
  const ms = Math.max(0, end - step.startedAt);
  if (ms < 1000) {
    return `${ms}ms`;
  }
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

function hasOutput(step: TaskRunStepState): boolean {
  if (step.error) {
    return true;
  }
  if (step.output == null) {
    return false;
  }
  if (typeof step.output === "string") {
    return step.output.length > 0;
  }
  return true;
}

function StepOutput({ step }: { step: TaskRunStepState }) {
  if (step.error) {
    return (
      <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-sm border border-border/60 bg-muted/40 px-3 py-2 font-mono text-[12px] leading-relaxed text-destructive">
        {step.error}
      </pre>
    );
  }
  if (step.output == null) {
    return null;
  }
  const isString = typeof step.output === "string";
  if (isString) {
    return (
      <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-sm border border-border/60 bg-muted/40 px-3 py-2 font-mono text-[12px] leading-relaxed text-foreground">
        {step.output as string}
      </pre>
    );
  }
  return (
    <pre className="mt-2 overflow-x-auto rounded-sm border border-border/60 bg-muted/40 px-3 py-2 font-mono text-[12px] leading-relaxed text-foreground">
      {JSON.stringify(step.output, null, 2)}
    </pre>
  );
}

function TimelineRow({
  step,
  isLast,
  parallel,
}: {
  step: TaskRunStepState;
  isLast: boolean;
  parallel: boolean;
}) {
  const [open, setOpen] = useState(false);
  const expandable = hasOutput(step);
  const dimmed =
    step.status === "skipped" || step.status === "cancelled"
      ? "opacity-60"
      : "";
  const duration = formatStepDuration(step);

  return (
    <li
      className={cn("relative flex gap-3 pl-1 pr-1", dimmed)}
      data-step-id={step.nodeId}
      data-step-status={step.status}
      data-testid={`task-step-${step.nodeId}`}
    >
      {!isLast && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-[12px] top-7 bottom-[-12px] w-px bg-border"
        />
      )}
      <div className="relative z-10 mt-[6px] flex size-[18px] shrink-0 items-center justify-center bg-background">
        <TaskStatusMark size="md" status={step.status} />
      </div>

      <Collapsible
        className="min-w-0 flex-1 pb-3"
        onOpenChange={setOpen}
        open={open}
      >
        <CollapsibleTrigger
          className={cn(
            "group/row -ml-2 flex w-full items-start gap-2 rounded-sm px-2 py-1 text-left transition-colors",
            expandable
              ? "hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.04]"
              : "cursor-default"
          )}
          disabled={!expandable}
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="truncate text-[14px] leading-tight text-foreground">
                {step.title ?? step.nodeId}
              </span>
              {parallel && (
                <span className="shrink-0 text-[10px] uppercase tracking-[0.08em] text-muted-foreground/70">
                  · parallel
                </span>
              )}
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <KindIcon kind={step.kind} />
              <span className="lowercase tracking-wide">
                {KIND_LABEL[step.kind]}
              </span>
              <span className="text-border">·</span>
              <span className="font-mono text-[10.5px] text-muted-foreground/80">
                {step.nodeId}
              </span>
              {duration && (
                <>
                  <span className="text-border">·</span>
                  <span className="font-mono tabular-nums">{duration}</span>
                </>
              )}
            </div>
          </div>
          {expandable && (
            <ChevronRightIcon
              aria-hidden="true"
              className={cn(
                "mt-1 size-3.5 shrink-0 stroke-[1.5] text-muted-foreground transition-transform duration-150",
                open && "rotate-90"
              )}
            />
          )}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <StepOutput step={step} />
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

export function TaskTimeline({ state }: { state: TaskRunState }) {
  if (state.generationOrder.length === 0) {
    if (state.status === "planning" || state.status === "pending") {
      return (
        <div
          className="flex items-center gap-2 py-3 text-[13px] text-muted-foreground"
          data-testid="task-plan-empty"
        >
          <TaskStatusMark size="sm" status="planning" />
          <span>Drafting plan</span>
        </div>
      );
    }
    return (
      <div
        className="py-3 text-[13px] text-muted-foreground"
        data-testid="task-plan-empty"
      >
        No plan generated.
      </div>
    );
  }

  // Flatten ordered list of steps with parallel-grouping awareness.
  const flat: { step: TaskRunStepState; parallel: boolean }[] = [];
  for (const generation of state.generationOrder) {
    const isParallel = generation.length > 1;
    for (const nodeId of generation) {
      const step = state.steps[nodeId];
      if (!step) {
        continue;
      }
      flat.push({ step, parallel: isParallel });
    }
  }

  return (
    <ol className="flex flex-col" data-testid="task-plan-dag">
      {flat.map(({ step, parallel }, i) => (
        <TimelineRow
          isLast={i === flat.length - 1}
          key={step.nodeId}
          parallel={parallel}
          step={step}
        />
      ))}
    </ol>
  );
}
