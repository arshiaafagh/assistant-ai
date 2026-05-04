/**
 * Phase 4 — self-heal entrypoint.
 *
 * Called by the Tier 2 failure path when a heal-eligible error occurs and the
 * Browserbase session is still alive. Reuses the same session (the browser
 * state is the resume point — no re-navigation, no re-fill, no re-login),
 * runs the orchestrator with a recovery prompt via discover(), and returns
 * the recovered result.
 *
 * The session is NOT closed here. The caller (Tier 2) owns session lifecycle.
 *
 * See 13-failure-recovery.md "Self-healing — Tier 2 → Tier 3 mid-run".
 */

import type { BrowserbaseSession } from "@/lib/browser-control/browser/browserbase-client";
import {
  type DiscoverResult,
  discover,
  type ExistingSession,
  type RecoveryContext,
} from "@/lib/browser-control/discovery";
import type { ReplayResult } from "@/lib/browser-control/replay/engine";
import { interpolateString } from "@/lib/browser-control/replay/interpolate";
import type { WorkflowStep } from "@/lib/browser-control/types";
import type { ResolvedVariables } from "@/lib/browser-control/variables/bindings";
import type { BrowserWorkflow } from "@/lib/db/schema";
import type { ToolContext } from "@/lib/tools/types";

export type SelfHealArgs = {
  workflow: BrowserWorkflow;
  replayResult: Extract<ReplayResult, { ok: false }>;
  session: BrowserbaseSession;
  resolvedVariables: ResolvedVariables;
  ctx: ToolContext;
  userId: string;
};

export type SelfHealResult = DiscoverResult;

/**
 * Hands off a failed Tier 2 replay to the Tier 3 orchestrator while preserving
 * the live browser context. On success, persists the merged workflow as a new
 * version of the original.
 */
export function selfHeal(args: SelfHealArgs): Promise<SelfHealResult> {
  const { workflow, replayResult, session, resolvedVariables, ctx, userId } =
    args;

  ctx.emit({
    kind: "log",
    level: "info",
    message: `Step ${replayResult.failedStepIndex + 1} failed (${replayResult.error.message}); attempting recovery via Tier 3.`,
  });
  ctx.emit({
    kind: "browser-action",
    action: `Self-healing from step ${replayResult.failedStepIndex + 1}`,
    result: "failed",
  });

  const currentUrl = safeGetCurrentUrl(session);

  const recoveryContext: RecoveryContext = {
    workflow,
    failedStepIndex: replayResult.failedStepIndex,
    partialBindings: replayResult.bindings,
    currentUrl,
  };

  const existingSession: ExistingSession = {
    sessionId: session.id,
    liveViewUrl: session.liveViewUrl,
    stagehand: session.stagehand,
  };

  return discover({
    userGoal: deriveOriginalGoal(workflow, resolvedVariables),
    userId,
    ctx,
    platformDomain: workflow.targetDomain,
    recoveryContext,
    existingSession,
  });
}

function safeGetCurrentUrl(session: BrowserbaseSession): string {
  try {
    const page = session.stagehand.context.activePage();
    if (!page) {
      return "";
    }
    return page.url();
  } catch {
    return "";
  }
}

/**
 * Reconstructs a natural-language goal from the workflow's intent description
 * with resolved variables interpolated, so the recovery agent has the same
 * context the original Tier 3 agent would have had.
 */
function deriveOriginalGoal(
  workflow: BrowserWorkflow,
  resolved: ResolvedVariables
): string {
  // The intentDescription is the canonical goal sentence. Interpolate any
  // {{var}} references so the recovery agent sees concrete values. Fall back
  // to the raw description if a referenced variable is unresolved.
  let interpolated = workflow.intentDescription;
  try {
    interpolated = interpolateString(workflow.intentDescription, resolved, {});
  } catch {
    // Leave placeholders intact — the agent will still see the binding list below.
  }

  // Append a compact variable summary so the agent can reason about inputs
  // not mentioned in the intent sentence (e.g. file paths).
  const varEntries = Object.entries(resolved)
    .filter(([, v]) => typeof v === "string" || typeof v === "number")
    .map(([k, v]) => `${k}=${truncate(String(v), 80)}`);

  if (varEntries.length === 0) {
    return interpolated;
  }
  return `${interpolated}\n\nInputs: ${varEntries.join(", ")}`;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * Returns the workflow steps that were preserved (already executed before
 * the failure). Used by callers that want to inspect the boundary.
 */
export function preservedSteps(
  workflow: BrowserWorkflow,
  failedStepIndex: number
): WorkflowStep[] {
  return (workflow.steps as WorkflowStep[]).slice(0, failedStepIndex);
}
