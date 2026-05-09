"use client";

import { CheckIcon, CircleAlertIcon, LoaderIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  BrowserAction,
  BrowserRunState,
  ToolRunStep,
} from "@/components/chat/tool-runs-provider";
import { cn } from "@/lib/utils";

type BrowserControlPanelProps = {
  browserState: BrowserRunState;
  isOpen: boolean;
  steps: ToolRunStep[];
  onClose: () => void;
};

function formatTimestamp(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function ActionRow({ action }: { action: BrowserAction }) {
  return (
    <div className="flex items-start gap-2 py-1 font-mono text-[11px]">
      <time
        className="shrink-0 text-muted-foreground/50 tabular-nums"
        dateTime={new Date(action.timestamp).toISOString()}
      >
        {formatTimestamp(action.timestamp)}
      </time>
      <span
        className={cn(
          "min-w-0 flex-1 break-words",
          action.result === "failed" ? "text-destructive" : "text-foreground/80"
        )}
      >
        {action.action}
        {action.target ? (
          <span className="ml-1 text-muted-foreground/60">{action.target}</span>
        ) : null}
      </span>
      {action.result === "ok" ? (
        <CheckIcon className="mt-0.5 size-3 shrink-0 text-[#A3E635]" />
      ) : action.result === "failed" ? (
        <CircleAlertIcon className="mt-0.5 size-3 shrink-0 text-destructive" />
      ) : null}
    </div>
  );
}

function StepIndicator({ step }: { step: ToolRunStep }) {
  return (
    <div className="flex items-center gap-1.5 py-0.5">
      <span className="mt-px shrink-0">
        {step.status === "running" ? (
          <LoaderIcon className="size-2.5 animate-spin text-[#A3E635]" />
        ) : step.status === "done" ? (
          <CheckIcon className="size-2.5 text-foreground/50" />
        ) : step.status === "failed" ? (
          <CircleAlertIcon className="size-2.5 text-destructive" />
        ) : (
          <span className="block size-2.5 rounded-full border border-muted-foreground/30" />
        )}
      </span>
      <span
        className={cn(
          "min-w-0 truncate font-mono text-[10px]",
          step.status === "running" && "text-[#A3E635]",
          step.status === "done" && "text-muted-foreground/60",
          step.status === "pending" && "text-muted-foreground/40",
          step.status === "failed" && "text-destructive"
        )}
      >
        {step.title}
      </span>
    </div>
  );
}

/**
 * Live browser panel for web-automation tool runs.
 *
 * Layout (per 10-ui-transparency.md spec):
 * - Top 70%: Browserbase iframe with optional thinking overlay.
 * - Bottom 30%: Scrolling action log.
 * - Left rail: step list (rendered outside when steps exist).
 *
 * Closing the panel does NOT cancel the server-side run.
 */
export function BrowserControlPanel({
  browserState,
  isOpen,
  steps,
  onClose,
}: BrowserControlPanelProps) {
  const logRef = useRef<HTMLDivElement>(null);
  const [userScrolled, setUserScrolled] = useState(false);
  const isRunning = browserState.viewStatus === "open";

  // Auto-scroll action log unless the user scrolled up.
  useEffect(() => {
    if (!userScrolled && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [browserState.actionLog, userScrolled]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden rounded-[10px]",
        "border border-border/50 bg-[#141416]",
        "w-full"
      )}
      style={{ height: "520px" }}
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border/40 px-3 py-2">
        <div className="flex items-center gap-2">
          {isRunning ? (
            <LoaderIcon className="size-3.5 animate-spin text-[#A3E635]" />
          ) : (
            <CheckIcon className="size-3.5 text-muted-foreground/60" />
          )}
          <span className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground/70">
            Live browser
          </span>
          {isRunning && (
            <span className="rounded-[3px] bg-[#A3E635]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#A3E635]">
              Running
            </span>
          )}
        </div>
        <button
          aria-label="Close browser panel"
          className="rounded p-1 text-muted-foreground/50 transition-colors hover:text-foreground"
          onClick={onClose}
          type="button"
        >
          <XIcon className="size-3.5" />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {/* Live view iframe — 70% height */}
        <div className="relative flex-[7] overflow-hidden border-b border-border/30">
          {browserState.liveViewUrl ? (
            <>
              <iframe
                allow="clipboard-read; clipboard-write"
                className="size-full border-0"
                referrerPolicy="no-referrer"
                sandbox="allow-scripts allow-same-origin allow-forms"
                src={browserState.liveViewUrl}
                title="Live browser session"
              />
              {browserState.thinking ? (
                <div
                  className={cn(
                    "pointer-events-none absolute left-2 top-2 z-10",
                    "max-w-[80%] rounded-[6px] bg-black/60 px-2 py-1",
                    "italic font-serif text-[11px] text-white/80 backdrop-blur-sm"
                  )}
                >
                  {browserState.thinking}
                </div>
              ) : null}
            </>
          ) : (
            <div className="flex size-full items-center justify-center">
              <LoaderIcon className="size-5 animate-spin text-muted-foreground/40" />
            </div>
          )}
        </div>

        {/* Action log — 30% height */}
        <div
          className="flex-[3] overflow-y-auto px-3 py-2"
          onScroll={(e) => {
            const el = e.currentTarget;
            const atBottom =
              el.scrollHeight - el.scrollTop <= el.clientHeight + 32;
            setUserScrolled(!atBottom);
          }}
          ref={logRef}
        >
          {browserState.actionLog.length === 0 ? (
            <p className="py-2 font-mono text-[11px] text-muted-foreground/40">
              Waiting for actions…
            </p>
          ) : (
            <ol>
              {browserState.actionLog.map((action, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: action log is append-only
                <li key={i}>
                  <ActionRow action={action} />
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>

      {/* Step list — shown below if steps are present */}
      {steps.length > 0 ? (
        <div className="border-t border-border/30 px-3 py-2">
          <ol className="flex flex-wrap gap-x-4">
            {steps.map((step) => (
              <li key={step.id}>
                <StepIndicator step={step} />
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  );
}
