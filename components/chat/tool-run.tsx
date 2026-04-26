"use client";

import {
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  DownloadIcon,
  LoaderIcon,
} from "lucide-react";
import { useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { skillManifestById } from "@/lib/skills/manifest";
import type { SkillStepStatus } from "@/lib/skills/types";
import { cn } from "@/lib/utils";
import {
  type SkillRunState,
  type SkillRunStatus,
  useSkillRun,
} from "./skill-runs-provider";

// Visual treatment per OI design philosophy:
// - Dark surface card, 0.5px border, 10px radius, no drop shadow
// - Status text minimal: "Running" / "Done" / "Failed"
// - Sentence case throughout, no emoji, Lucide icons only
// - Step reveal at 150ms ease-out
// - One accent color at most (status icon for running)

type SkillRunProps = {
  // Tool call id from the AI SDK part. Used to look up streamed progress.
  runId: string;
  // The static skill id (from the tool name).
  skillId: string;
  // Tool part state from AI SDK so we render correctly even before the
  // first progress event arrives, or after the stream ends.
  toolState?: string;
  // Optional final result, shown collapsed at the bottom on completion.
  result?: unknown;
  // Optional error text from the tool part.
  errorText?: string;
};

const statusLabel: Record<SkillRunStatus, string> = {
  started: "Running",
  running: "Running",
  completed: "Done",
  failed: "Failed",
};

const stepStatusIcon: Record<SkillStepStatus, React.ReactNode> = {
  pending: <CircleDashedIcon className="size-3.5 text-muted-foreground/60" />,
  running: <LoaderIcon className="size-3.5 animate-spin text-foreground" />,
  done: <CheckIcon className="size-3.5 text-foreground" />,
  failed: <CircleAlertIcon className="size-3.5 text-destructive" />,
};

function StatusPill({ status }: { status: SkillRunStatus }) {
  const isRunning = status === "started" || status === "running";
  const isFailed = status === "failed";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-[4px] px-1.5 py-0.5 text-[10px] tracking-wide",
        "font-mono uppercase",
        isRunning && "bg-foreground/[0.06] text-foreground/80",
        status === "completed" && "bg-foreground/[0.04] text-muted-foreground",
        isFailed && "bg-destructive/10 text-destructive"
      )}
    >
      {isRunning && <LoaderIcon className="size-3 animate-spin" />}
      {status === "completed" && <CheckIcon className="size-3" />}
      {isFailed && <CircleAlertIcon className="size-3" />}
      {statusLabel[status]}
    </span>
  );
}

function StepRow({
  step,
  index,
}: {
  step: SkillRunState["steps"][number];
  index: number;
}) {
  return (
    <div
      className="flex items-start gap-2.5 py-1.5 animate-[fade-up_0.15s_ease-out]"
      data-testid={`skill-run-step-${step.id}`}
    >
      <div className="mt-[3px] flex size-3.5 shrink-0 items-center justify-center">
        {stepStatusIcon[step.status]}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-[10px] text-muted-foreground/60 tabular-nums">
            {String(index + 1).padStart(2, "0")}
          </span>
          <span
            className={cn(
              "min-w-0 break-words text-[12px] leading-[1.55]",
              step.status === "pending" && "text-muted-foreground/70",
              step.status !== "pending" && "text-foreground"
            )}
          >
            {step.title}
          </span>
        </div>
        {step.detail && step.status === "running" && (
          <span className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
            {step.detail}
          </span>
        )}
        {step.error && (
          <span className="mt-0.5 text-[11px] text-destructive">
            {step.error}
          </span>
        )}
      </div>
    </div>
  );
}

type GeneratedFile = {
  id: string;
  filename: string;
  mediaType: string;
  size: number;
  downloadUrl: string;
  downloadPath?: string;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1_048_576) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

function FileDownloadList({ files }: { files: GeneratedFile[] }) {
  const downloadable = files.filter(
    (f) => Boolean(f.downloadPath) || Boolean(f.downloadUrl)
  );
  if (downloadable.length === 0) {
    return null;
  }

  return (
    <div className="mt-2 flex flex-col gap-1 border-t border-border/30 pt-2">
      {downloadable.map((file) => (
        <a
          className={cn(
            "flex items-center gap-2.5 rounded-md px-2 py-1.5",
            "text-[12px] text-foreground transition-colors",
            "hover:bg-foreground/[0.05]"
          )}
          download={file.filename}
          href={file.downloadPath || file.downloadUrl}
          key={file.id}
        >
          <DownloadIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate font-mono">
            {file.filename}
          </span>
          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
            {formatBytes(file.size)}
          </span>
        </a>
      ))}
    </div>
  );
}

function extractFiles(result: unknown): GeneratedFile[] {
  if (
    result !== null &&
    typeof result === "object" &&
    "files" in result &&
    Array.isArray((result as { files: unknown }).files)
  ) {
    return (result as { files: GeneratedFile[] }).files.filter((f) => {
      if (!(f && typeof f === "object")) {
        return false;
      }
      const hasPath =
        typeof f.downloadPath === "string" && f.downloadPath.length > 0;
      const hasUrl =
        typeof f.downloadUrl === "string" && f.downloadUrl.length > 0;
      return hasPath || hasUrl;
    });
  }
  return [];
}

export function SkillRun({
  runId,
  skillId,
  toolState,
  result,
  errorText,
}: SkillRunProps) {
  const run = useSkillRun(runId);
  const manifest = skillManifestById[skillId];

  // Resolve a sensible status when no progress events have landed yet
  // (e.g., initial input-streaming, or a chat reload that pre-dates the run).
  const status: SkillRunStatus = run?.status
    ? run.status
    : toolState === "output-available"
      ? "completed"
      : toolState === "output-error" || toolState === "output-denied"
        ? "failed"
        : "running";

  const skillName = run?.skillName ?? manifest?.name ?? skillId;
  const steps = run?.steps ?? [];
  const liveMessage = run?.liveMessage;
  const error = run?.error ?? errorText;

  const [open, setOpen] = useState(true);
  const [resultOpen, setResultOpen] = useState(false);

  const hasResult = status === "completed" && result != null;

  return (
    <div
      className={cn(
        "w-full max-w-[min(100%,560px)] overflow-hidden rounded-[10px]",
        "border border-border/50 bg-card/60",
        "transition-colors"
      )}
      data-testid={`skill-run-${runId}`}
    >
      <Collapsible onOpenChange={setOpen} open={open}>
        <CollapsibleTrigger
          className={cn(
            "group flex w-full items-center justify-between gap-3 px-3.5 py-2.5",
            "text-left transition-colors hover:bg-foreground/[0.02]"
          )}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground/70">
              Skill
            </span>
            <span className="text-[13px] font-medium text-foreground">
              {skillName}
            </span>
            <StatusPill status={status} />
          </div>
          <ChevronDownIcon
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
              !open && "-rotate-90"
            )}
          />
        </CollapsibleTrigger>

        <CollapsibleContent>
          <div className="border-t border-border/40 px-3.5 py-2">
            {steps.length === 0 ? (
              <div className="py-2 text-[12px] text-muted-foreground">
                {status === "running"
                  ? "Starting…"
                  : status === "failed"
                    ? "Failed before any steps ran."
                    : "No steps reported."}
              </div>
            ) : (
              <ol className="flex flex-col">
                {steps.map((step, i) => (
                  <StepRow index={i} key={step.id} step={step} />
                ))}
              </ol>
            )}

            {liveMessage && status !== "completed" && status !== "failed" && (
              <div className="mt-2 border-t border-border/30 pt-2 font-mono text-[11px] text-muted-foreground">
                {liveMessage}
              </div>
            )}

            {error && (
              <div className="mt-2 rounded-md border border-destructive/30 bg-destructive/[0.06] px-2.5 py-2 text-[12px] text-destructive">
                {error}
              </div>
            )}

            <FileDownloadList files={extractFiles(result)} />

            {hasResult && (
              <Collapsible
                className="mt-2 border-t border-border/30 pt-2"
                onOpenChange={setResultOpen}
                open={resultOpen}
              >
                <CollapsibleTrigger
                  className={cn(
                    "flex w-full items-center justify-between gap-2",
                    "font-mono text-[10px] uppercase tracking-wider text-muted-foreground/80",
                    "hover:text-foreground"
                  )}
                >
                  <span>Result</span>
                  <ChevronDownIcon
                    className={cn(
                      "size-3.5 transition-transform duration-150",
                      !resultOpen && "-rotate-90"
                    )}
                  />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2.5 font-mono text-[11px] text-muted-foreground">
                    {typeof result === "string"
                      ? result
                      : JSON.stringify(result, null, 2)}
                  </pre>
                </CollapsibleContent>
              </Collapsible>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
