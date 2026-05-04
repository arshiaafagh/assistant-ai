"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type UserActionCardProps = {
  runId: string;
  reason: string;
  onContinued?: () => void;
};

/**
 * Renders the "action required" notice with a Continue button.
 *
 * Used for CAPTCHA challenges and other in-iframe actions that the user
 * must complete before the run can resume. Clicking Continue POSTs to
 * /api/browser-control/continue which signals the orchestrator's
 * `request_user_action` tool (or Tier 2 replay's CAPTCHA detector) to
 * resume.
 */
export function UserActionCard({
  runId,
  reason,
  onContinued,
}: UserActionCardProps) {
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleContinue = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/browser-control/continue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "Unknown error" }));
        setError(body.error ?? "Failed to continue.");
        setSubmitting(false);
        return;
      }
      setDone(true);
      setSubmitting(false);
      onContinued?.();
    } catch {
      setError("Network error. Please retry.");
      setSubmitting(false);
    }
  };

  return (
    <div
      className={cn(
        "mt-2 rounded-[8px] border border-border/50 bg-card/40 px-3 py-2.5",
        "text-[12px] text-foreground"
      )}
    >
      <div className="flex flex-col gap-0.5">
        <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground/70">
          Action required
        </span>
        <p className="mt-0.5">{reason}</p>
      </div>
      {error ? (
        <div className="mt-2 text-[11px] text-destructive">{error}</div>
      ) : null}
      <div className="mt-2 flex justify-end">
        <Button
          className="h-7 px-3 text-[12px]"
          disabled={submitting || done}
          onClick={handleContinue}
          size="sm"
          type="button"
          variant={done ? "outline" : "default"}
        >
          {done ? "Continuing…" : submitting ? "Continuing…" : "Continue"}
        </Button>
      </div>
    </div>
  );
}
