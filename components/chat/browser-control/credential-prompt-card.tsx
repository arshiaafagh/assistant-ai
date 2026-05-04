"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

type CredentialPromptCardProps = {
  platform: string;
  label: string;
  fields: ("username" | "password" | "totp")[];
  onSubmitted?: () => void;
};

/**
 * Inline credential collection form rendered inside a tool-run card.
 *
 * Hard rules:
 * - Values POST directly to /api/credentials/store. They never enter the chat
 *   message stream or any AI surface.
 * - Local component state holds the values briefly; once submitted they are
 *   cleared and the form is replaced with a confirmation.
 */
export function CredentialPromptCard({
  platform,
  label,
  fields,
  onSubmitted,
}: CredentialPromptCardProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/credentials/store", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          platform,
          label,
          username: fields.includes("username") ? username : undefined,
          password: fields.includes("password") ? password : undefined,
          totpSecret: fields.includes("totp") ? totp : undefined,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "Unknown error" }));
        setError(body.error ?? "Failed to save credentials.");
        setSubmitting(false);
        return;
      }
      setUsername("");
      setPassword("");
      setTotp("");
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
        Credentials saved for {label}. Continuing the run…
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
          Sign-in required
        </span>
        <span className="text-[12px] text-foreground">
          Enter your {label} credentials. They are encrypted and never shared
          with the assistant.
        </span>
      </div>

      {fields.includes("username") ? (
        <div className="flex flex-col gap-1">
          <Label className="text-[11px]" htmlFor="bc-username">
            Username or email
          </Label>
          <Input
            autoComplete="username"
            className="h-8 text-[12px]"
            id="bc-username"
            onChange={(e) => setUsername(e.target.value)}
            required
            type="text"
            value={username}
          />
        </div>
      ) : null}

      {fields.includes("password") ? (
        <div className="flex flex-col gap-1">
          <Label className="text-[11px]" htmlFor="bc-password">
            Password
          </Label>
          <Input
            autoComplete="current-password"
            className="h-8 text-[12px]"
            id="bc-password"
            onChange={(e) => setPassword(e.target.value)}
            required
            type="password"
            value={password}
          />
        </div>
      ) : null}

      {fields.includes("totp") ? (
        <div className="flex flex-col gap-1">
          <Label className="text-[11px]" htmlFor="bc-totp">
            TOTP secret (optional)
          </Label>
          <Input
            className="h-8 font-mono text-[12px]"
            id="bc-totp"
            onChange={(e) => setTotp(e.target.value)}
            type="text"
            value={totp}
          />
        </div>
      ) : null}

      {error ? (
        <div className="text-[11px] text-destructive">{error}</div>
      ) : null}

      <Button
        className="h-7 self-end px-3 text-[12px]"
        disabled={submitting}
        size="sm"
        type="submit"
      >
        {submitting ? "Saving…" : "Save and continue"}
      </Button>
    </form>
  );
}
