/**
 * Entry point for the web-automation catalog tool.
 *
 * Phase 2 adds Tier 2 replay: on a routing match, variables are resolved
 * from the user's goal, a Browserbase session is opened, and the saved
 * workflow steps are replayed via raw Playwright — no AI calls during execution.
 *
 * A WorkflowRun row is always written at the end, regardless of outcome.
 */

import type { Page } from "@playwright/test";
import { z } from "zod";
import {
  type BrowserbaseSession,
  setupSession,
  teardownSession,
} from "@/lib/browser-control/browser/browserbase-client";
import { acquireUserSlot } from "@/lib/browser-control/concurrency";
import { buildCredentialInjector } from "@/lib/browser-control/credentials/inject";
import { discover } from "@/lib/browser-control/discovery";
import {
  classifyError,
  NotAuthenticatedError,
  UserFacingError,
} from "@/lib/browser-control/errors";
import { runHandAuthored } from "@/lib/browser-control/hand-authored/runner";
import type { HandAuthoredWorkflow } from "@/lib/browser-control/hand-authored/types";
import { clearRun } from "@/lib/browser-control/orchestration/pending-events";
import { recordRun } from "@/lib/browser-control/persistence/runs";
import {
  maybeDeprecate,
  maybePromoteTrust,
} from "@/lib/browser-control/persistence/trust";
import {
  updateWorkflowOnFailure,
  updateWorkflowOnSuccess,
} from "@/lib/browser-control/persistence/workflows";
import { assertTier3Quota, checkDailyQuota } from "@/lib/browser-control/quota";
import { replay } from "@/lib/browser-control/replay/engine";
import type { BrowserPage } from "@/lib/browser-control/replay/selectors";
import { selfHeal } from "@/lib/browser-control/replay/self-healing";
import { route, routeSelfHeal } from "@/lib/browser-control/router";
import { persistSession } from "@/lib/browser-control/sessions/persist";
import {
  discardSession,
  restoreSession,
} from "@/lib/browser-control/sessions/restore";
import type { SessionContext } from "@/lib/browser-control/sessions/types";
import { isOnLoginPage } from "@/lib/browser-control/sessions/validate";
import { resolveVariables } from "@/lib/browser-control/variables/resolver";
import type { ToolContext } from "@/lib/tools/types";

const inputSchema = z.object({
  goal: z.string().min(1),
  targetHints: z.array(z.string()).optional(),
});

type Input = z.infer<typeof inputSchema>;

export async function runWebAutomation(
  input: Input,
  ctx: ToolContext
): Promise<{
  ok: boolean;
  summary: string;
  workflowId?: string;
  errorCode?: string;
}> {
  const userId = ctx.session.user?.id;
  if (!userId) {
    const err = new NotAuthenticatedError();
    ctx.emit({ kind: "failed", error: err.message });
    return { ok: false, summary: err.message, errorCode: err.code };
  }

  const startedAt = Date.now();

  ctx.emit({ kind: "log", level: "info", message: "Starting web automation…" });

  // Phase 7 — daily quota check before doing any expensive work.
  let dailyCounts: Awaited<ReturnType<typeof checkDailyQuota>>;
  try {
    dailyCounts = await checkDailyQuota(userId);
  } catch (err) {
    return failFast({ err, ctx, userId, goal: input.goal, startedAt });
  }

  // Phase 7 — per-user concurrency lock. Released in finally below.
  let slot: Awaited<ReturnType<typeof acquireUserSlot>>;
  try {
    slot = await acquireUserSlot(userId);
  } catch (err) {
    return failFast({ err, ctx, userId, goal: input.goal, startedAt });
  }

  try {
    const decision = await route({ goal: input.goal, userId, ctx });

    if (decision.tier === 1) {
      return await runTier1({ input, decision, userId, startedAt, ctx });
    }

    if (decision.tier === 2) {
      return await runTier2({ input, decision, userId, startedAt, ctx });
    }

    // Tier 3 — enforce Tier-3-specific daily cap before running.
    try {
      assertTier3Quota(userId, dailyCounts);
    } catch (err) {
      return failFast({ err, ctx, userId, goal: input.goal, startedAt });
    }

    ctx.emit({
      kind: "log",
      level: "info",
      message: "Tier 3 selected — running AI discovery",
    });

    const result = await discover({
      userGoal: input.goal,
      userId,
      ctx,
      platformDomain: decision.tier === 3 ? decision.targetDomain : undefined,
    });
    const durationMs = Date.now() - startedAt;

    await safeRecordRun({
      workflowId: result.workflowId ?? null,
      userId,
      tier: "3",
      outcome: result.ok ? "success" : "failed",
      goal: input.goal,
      browserbaseSessionId: result.sessionId ?? null,
      durationMs,
      errorSummary: result.ok ? null : result.summary,
      ctx,
    });

    return {
      ok: result.ok,
      summary: result.summary,
      workflowId: result.workflowId,
    };
  } finally {
    // Best-effort cleanup of any pending UI signals tied to this run id.
    clearRun(ctx.runId);
    try {
      await slot.release();
    } catch {
      // Non-fatal — advisory locks die with their connection anyway.
    }
  }
}

/**
 * Phase 7 — record a hard-failed run (quota / concurrency / auth) and emit
 * the user-facing failure event. Returns the structured result the catalog
 * tool hands back to the chat model.
 */
async function failFast(args: {
  err: unknown;
  ctx: ToolContext;
  userId: string;
  goal: string;
  startedAt: number;
}): Promise<{
  ok: false;
  summary: string;
  errorCode?: string;
}> {
  const { err, ctx, userId, goal, startedAt } = args;
  const message =
    err instanceof Error ? err.message : "Web automation could not start.";
  const errorCode =
    err instanceof UserFacingError
      ? err.code
      : (classifyError(err) ?? undefined);

  ctx.emit({ kind: "failed", error: message });

  await safeRecordRun({
    workflowId: null,
    userId,
    tier: "3",
    outcome: "aborted",
    goal,
    browserbaseSessionId: null,
    durationMs: Date.now() - startedAt,
    errorSummary: message,
    ctx,
  });

  return { ok: false, summary: message, errorCode };
}

async function runTier1(args: {
  input: Input;
  decision: {
    tier: 1;
    workflow: HandAuthoredWorkflow;
    targetDomain: string;
    intentSentence: string;
  };
  userId: string;
  startedAt: number;
  ctx: ToolContext;
}): Promise<{ ok: boolean; summary: string; workflowId?: string }> {
  const { input, decision, userId, startedAt, ctx } = args;
  const { workflow, targetDomain } = decision;

  ctx.emit({
    kind: "log",
    level: "info",
    message: `Tier 1 selected — running hand-authored workflow ${workflow.id} (${workflow.intentDescription})`,
  });

  // Resolve variables from the user goal using the workflow's manifest.
  // Hand-authored workflows reuse the same resolver Tier 2 does so missing
  // inputs surface as the standard user-input-required event.
  const resolvedVariables = await resolveVariables({
    workflow: { variables: workflow.variables, targetDomain },
    userGoal: input.goal,
    ctx,
  });

  let session: BrowserbaseSession | null = null;
  let ok = false;
  let summary = "";
  let errorSummary: string | null = null;

  try {
    session = await setupSession({ userId });

    ctx.emit({
      kind: "live-view",
      sessionId: session.id,
      url: session.liveViewUrl,
      status: "open",
    });

    const sessionCtx = session.stagehand.context as unknown as SessionContext;
    const injector = buildCredentialInjector({ userId });

    await restoreSession({
      userId,
      platformDomain: targetDomain,
      context: sessionCtx,
    }).catch(() => ({ restored: false }));

    const page = session.stagehand.context.activePage() as Page | undefined;
    if (!page) {
      throw new Error("No active page after session setup.");
    }

    const result = await runHandAuthored({
      workflow,
      rawInput: resolvedVariables,
      page,
      creds: injector,
      ctx,
    });

    ok = true;
    summary =
      result.summary ?? `Workflow ${workflow.id} completed successfully.`;

    await persistSession({
      userId,
      platformDomain: targetDomain,
      context: sessionCtx,
    }).catch(() => ({ saved: false }));
  } catch (err) {
    ok = false;
    summary =
      err instanceof Error
        ? err.message
        : "Unexpected error during Tier 1 workflow.";
    errorSummary = summary;
  } finally {
    if (session) {
      const finalSession = session;
      try {
        await teardownSession(finalSession);
      } catch {
        // Non-fatal teardown failure.
      }
      ctx.emit({
        kind: "live-view",
        sessionId: finalSession.id,
        url: finalSession.liveViewUrl,
        status: "closed",
      });
    }
  }

  const durationMs = Date.now() - startedAt;

  await safeRecordRun({
    // Tier 1 workflows aren't backed by a BrowserWorkflow row — leave null.
    workflowId: null,
    userId,
    tier: "1",
    outcome: ok ? "success" : "failed",
    goal: input.goal,
    browserbaseSessionId: session?.id ?? null,
    durationMs,
    errorSummary,
    ctx,
  });

  ctx.emit(
    ok ? { kind: "completed", summary } : { kind: "failed", error: summary }
  );

  return { ok, summary };
}

async function runTier2(args: {
  input: Input;
  decision: {
    tier: 2;
    workflow: import("@/lib/db/schema").BrowserWorkflow;
    targetDomain: string;
    intentSentence: string;
  };
  userId: string;
  startedAt: number;
  ctx: ToolContext;
}): Promise<{ ok: boolean; summary: string; workflowId?: string }> {
  const { input, decision, userId, startedAt, ctx } = args;
  const { workflow } = decision;

  ctx.emit({
    kind: "log",
    level: "info",
    message: `Tier 2 selected — replaying workflow ${workflow.id} (${workflow.intentDescription})`,
  });

  // Resolve variables from the user's goal before opening the browser.
  const resolvedVariables = await resolveVariables({
    workflow,
    userGoal: input.goal,
    ctx,
  });

  const session = await setupSession({ userId });

  ctx.emit({
    kind: "live-view",
    sessionId: session.id,
    url: session.liveViewUrl,
    status: "open",
  });

  let replayOk = false;
  let summary = "";
  let errorSummary: string | null = null;
  let finalTier: "2" | "3" = "2";
  let finalOutcome:
    | "success"
    | "failed"
    | "self-healed"
    | "aborted"
    | "validation-failed" = "failed";
  let healedWorkflowId: string | undefined;

  // Phase 3: real credential injector + session restore.
  const injector = buildCredentialInjector({ userId });
  const sessionCtx = session.stagehand.context as unknown as SessionContext;

  try {
    // Restore session cookies BEFORE the first navigation.
    await restoreSession({
      userId,
      platformDomain: workflow.targetDomain,
      context: sessionCtx,
    }).catch(() => ({ restored: false }));

    const page = session.stagehand.context.activePage() as
      | BrowserPage
      | undefined;
    if (!page) {
      throw new Error("No active page after session setup.");
    }

    // If a restored session has expired and the platform redirected to a
    // login page, discard the saved session so the workflow can re-auth via
    // its credential_fill steps.
    try {
      const currentUrl = page.url();
      if (currentUrl && isOnLoginPage(currentUrl)) {
        await discardSession({ userId, platformDomain: workflow.targetDomain });
      }
    } catch {
      // Non-fatal — initial url may not be available before first navigation.
    }

    const result = await replay({
      workflow,
      resolvedVariables,
      page,
      stagehand: session.stagehand,
      creds: injector,
      ctx,
    });

    if (result.ok) {
      replayOk = true;
      finalOutcome = "success";
      summary = `Workflow completed successfully via cached replay (${workflow.intentDescription}).`;

      // Update counters and attempt trust promotion.
      await updateWorkflowOnSuccess(workflow.id);
      await maybePromoteTrust(workflow.id);

      // Persist session cookies for next time.
      await persistSession({
        userId,
        platformDomain: workflow.targetDomain,
        context: sessionCtx,
      }).catch(() => ({ saved: false }));
    } else {
      // Phase 4 — try to self-heal before declaring failure.
      const healDecision = await routeSelfHeal({
        workflow,
        failedStepIndex: result.failedStepIndex,
        error: result.error,
        alreadyHealed: false,
        sessionAlive: true,
      });

      if (healDecision.tier === 3) {
        // Update failure counters first — Tier 2 step did fail, even if we
        // recover via Tier 3 the original workflow took a hit.
        await updateWorkflowOnFailure(workflow.id);

        const healResult = await selfHeal({
          workflow,
          replayResult: result,
          session,
          resolvedVariables,
          ctx,
          userId,
        });

        if (healResult.ok) {
          replayOk = true;
          finalTier = "3";
          finalOutcome = "self-healed";
          healedWorkflowId = healResult.workflowId;
          summary = healResult.workflowId
            ? `Workflow recovered via self-heal — saved as v${healResult.newVersionNumber}.`
            : "Workflow recovered via self-heal (no new version saved — validator gate).";

          // Persist session cookies for next time.
          await persistSession({
            userId,
            platformDomain: workflow.targetDomain,
            context: sessionCtx,
          }).catch(() => ({ saved: false }));
        } else {
          replayOk = false;
          finalTier = "3";
          finalOutcome = "failed";
          summary = `Self-heal attempt failed: ${healResult.summary}`;
          errorSummary = summary;
          await maybeDeprecate(workflow.id);
        }
      } else {
        replayOk = false;
        finalOutcome = "failed";
        summary = `Replay failed at step ${result.failedStepIndex}: ${result.error.message} (${healDecision.reason})`;
        errorSummary = summary;

        await updateWorkflowOnFailure(workflow.id);
        await maybeDeprecate(workflow.id);
      }
    }
  } catch (err) {
    replayOk = false;
    summary =
      err instanceof Error
        ? err.message
        : "Unexpected error during Tier 2 replay.";
    errorSummary = summary;

    try {
      await updateWorkflowOnFailure(workflow.id);
      await maybeDeprecate(workflow.id);
    } catch {
      // Non-fatal counter update failure.
    }
  } finally {
    try {
      await teardownSession(session);
    } catch {
      // Non-fatal teardown failure.
    }

    ctx.emit({
      kind: "live-view",
      sessionId: session.id,
      url: session.liveViewUrl,
      status: "closed",
    });
  }

  const durationMs = Date.now() - startedAt;

  await safeRecordRun({
    workflowId: healedWorkflowId ?? workflow.id,
    userId,
    tier: finalTier,
    outcome: finalOutcome,
    goal: input.goal,
    browserbaseSessionId: session.id,
    durationMs,
    errorSummary,
    ctx,
  });

  ctx.emit(
    replayOk
      ? { kind: "completed", summary }
      : { kind: "failed", error: summary }
  );

  return {
    ok: replayOk,
    summary,
    workflowId: healedWorkflowId ?? workflow.id,
  };
}

async function safeRecordRun(args: {
  workflowId: string | null;
  userId: string;
  tier: "1" | "2" | "3";
  outcome:
    | "success"
    | "failed"
    | "self-healed"
    | "aborted"
    | "validation-failed";
  goal: string;
  browserbaseSessionId: string | null;
  durationMs: number;
  errorSummary: string | null;
  ctx: ToolContext;
}): Promise<void> {
  try {
    await recordRun({
      workflowId: args.workflowId,
      userId: args.userId,
      chatId: null,
      tier: args.tier,
      outcome: args.outcome,
      goal: args.goal,
      browserbaseSessionId: args.browserbaseSessionId,
      durationMs: args.durationMs,
      errorSummary: args.errorSummary,
    });
  } catch {
    args.ctx.emit({
      kind: "log",
      level: "warn",
      message: "Failed to record workflow run (non-fatal).",
    });
  }
}
