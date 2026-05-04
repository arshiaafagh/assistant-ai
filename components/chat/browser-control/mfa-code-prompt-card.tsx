"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

type MfaCodePromptCardProps = {
  runId: string;
  label: string;
  onSubmitted?: () => void;
};

/**
 * Inline one-time-code prompt rendered inside a tool-run card.
 *
 * Hard rules:
 * - The code POSTs directly to /api/browser-control/mfa-code. It never
 *   enters the chat message stream or any AI surface.
 * - On success the field is cleared and replaced with a confirmation.
 */
export function MfaCodePromptCard({
  runId,
  label,
  onSubmitted,
}: MfaCodePromptCardProps) {
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/browser-control/mfa-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId, code: code.trim() }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "Unknown error" }));
        setError(body.error ?? "Failed to submit code.");
        setSubmitting(false);
        return;
      }
      setCode("");
      setSubmitted(true);
      setSubmitting(false);
      onSubmitted?.();
    } catch {
      setError("Network error. Please retry.");
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div
        className={cn(
          "mt-2 rounded-[8px] border border-border/50 bg-card/40 px-3 py-2.5",
          "text-[12px] text-muted-foreground"
        )}
      >
        Code submitted. Continuing the run…
      </div>
    );
  }

  return (
    <form
      className={cn(
        "mt-2 flex flex-col gap-2 rounded-[8px] border border-border/50 bg-card/40 px-3 py-2.5"
      )}
      onSubmit={handleSubmit}
    >
      <div className="flex flex-col gap-0.5">
        <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground/70">
          One-time code required
        </span>
        <span className="text-[12px] text-foreground">{label}</span>
      </div>
      <div className="flex flex-col gap-1">
        <Label className="text-[11px]" htmlFor="bc-mfa-code">
          Code
        </Label>
        <Input
          autoComplete="one-time-code"
          className="h-8 font-mono text-[12px] tracking-widest"
          id="bc-mfa-code"
          inputMode="numeric"
          onChange={(e) => setCode(e.target.value)}
          required
          type="text"
          value={code}
        />
      </div>
      {error ? (
        <div className="text-[11px] text-destructive">{error}</div>
      ) : null}
      <Button
        className="h-7 self-end px-3 text-[12px]"
        disabled={submitting || code.trim().length === 0}
        size="sm"
        type="submit"
      >
        {submitting ? "Submitting…" : "Submit code"}
      </Button>
    </form>
  );
}
