/**
 * Tier 3 discovery flow.
 *
 * Phase 2 adds: sanitizer, validator, and workflow persistence.
 * A successful run that passes validation is saved as a new BrowserWorkflow
 * (trustLevel: "unverified"), which becomes eligible for Tier 2 on the next
 * matching request.
 *
 * The caller (index.ts) writes the WorkflowRun row regardless of outcome.
 */

import type { V3 } from "@browserbasehq/stagehand";
import { config } from "@/lib/browser-control/config";
import { buildCredentialInjector } from "@/lib/browser-control/credentials/inject";
import { Recorder } from "@/lib/browser-control/discovery/recorder";
import { sanitize } from "@/lib/browser-control/discovery/sanitizer";
import { createStagehandSession } from "@/lib/browser-control/discovery/stagehand-runner";
import {
  capturePageSnapshot,
  validate,
} from "@/lib/browser-control/discovery/validator";
import { buildOrchestratorAgent } from "@/lib/browser-control/orchestration/agent";
import { Guardrails } from "@/lib/browser-control/orchestration/guardrails";
import {
  persistRecoveredWorkflow,
  saveWorkflow,
} from "@/lib/browser-control/persistence/workflows";
import { persistSession } from "@/lib/browser-control/sessions/persist";
import { restoreSession } from "@/lib/browser-control/sessions/restore";
import type { SessionContext } from "@/lib/browser-control/sessions/types";
import type { WorkflowStep } from "@/lib/browser-control/types";
import type { Bindings } from "@/lib/browser-control/variables/bindings";
import type { BrowserWorkflow } from "@/lib/db/schema";
import type { ToolContext } from "@/lib/tools/types";

export type DiscoverResult = {
  ok: boolean;
  summary: string;
  workflowId?: string;
  sessionId: string;
  durationMs: number;
  /**
   * Phase 4: when this run was a self-heal recovery, the new workflow
   * version's number is reported so the caller can emit a workflow-updated
   * progress event.
   */
  newVersionNumber?: number;
};

/**
 * Phase 4 — describes a self-heal recovery context handed to discover().
 *
 * When set, discover() reuses the provided Browserbase session (no new
 * session is created and the session is NOT closed at the end), runs the
 * orchestrator with a recovery prompt, and persists the recovered workflow
 * as a new version of the original instead of as a fresh workflow.
 */
export type RecoveryContext = {
  workflow: BrowserWorkflow;
  failedStepIndex: number;
  partialBindings: Bindings;
  currentUrl: string;
};

export type ExistingSession = {
  sessionId: string;
  liveViewUrl: string;
  stagehand: V3;
};

/**
 * Runs a Tier 3 AI-discovery session for the given goal.
 *
 * On success: captures the final page snapshot, runs the validator, sanitizes
 * the recorded actions, and persists the workflow if validation passes.
 *
 * The Browserbase session is closed in the finally block. Page snapshot capture
 * happens BEFORE close so the browser is still alive when the validator inspects it.
 */
export async function discover(args: {
  userGoal: string;
  userId: string;
  ctx: ToolContext;
  /**
   * Optional platform domain for credential-aware tasks. If provided,
   * the orchestrator agent is wired with a credential injector + session
   * restore is attempted before the run. When unset, credential_inject
   * still works lazily — the agent can call it for any domain it ends up on.
   */
  platformDomain?: string;
  /**
   * Phase 4 — when present, run in recovery mode: reuse the provided
   * existingSession, prompt the orchestrator with a recovery template, and
   * persist the result as a new version of recoveryContext.workflow.
   */
  recoveryContext?: RecoveryContext;
  /**
   * Phase 4 — pre-existing Browserbase session to reuse instead of creating
   * a new one. The session is NOT closed by discover() when this is set —
   * the caller owns its lifecycle.
   */
  existingSession?: ExistingSession;
}): Promise<DiscoverResult> {
  const startedAt = Date.now();
  const recorder = new Recorder();
  const guardrails = new Guardrails();
  const isRecovery = Boolean(args.recoveryContext);

  const session: ExistingSession =
    args.existingSession ??
    (await createStagehandSession({ userId: args.userId }));
  const ownsSession = !args.existingSession;

  if (!isRecovery) {
    // Recovery mode emits its own live-view events upstream; avoid duplicating.
    args.ctx.emit({
      kind: "live-view",
      sessionId: session.sessionId,
      url: session.liveViewUrl,
      status: "open",
    });
  }

  let workflowId: string | undefined;
  let newVersionNumber: number | undefined;
  let agentFailed = false;
  let summary = "Task completed.";

  // Phase 3: build a credential injector for this user and (optionally)
  // restore the platform session before the agent starts.
  const injector = buildCredentialInjector({ userId: args.userId });
  const sessionCtx = session.stagehand.context as unknown as SessionContext;
  // Recovery mode skips restore — Tier 2 already restored cookies and the
  // browser state is exactly where Tier 2 left it.
  if (args.platformDomain && !isRecovery) {
    await restoreSession({
      userId: args.userId,
      platformDomain: args.platformDomain,
      context: sessionCtx,
    }).catch(() => ({ restored: false }));
  }

  try {
    const agent = buildOrchestratorAgent({
      stagehand: session.stagehand,
      recorder,
      ctx: args.ctx,
      guardrails,
      credentials: args.platformDomain
        ? {
            injector,
            platformDomain: args.platformDomain,
            userId: args.userId,
          }
        : undefined,
    });

    const initialPrompt = args.recoveryContext
      ? buildRecoveryPrompt({
          userGoal: args.userGoal,
          recovery: args.recoveryContext,
        })
      : `Complete the following task using the browser tools available to you.\n\nGoal: ${args.userGoal}`;

    try {
      const result = await agent.generate(initialPrompt, { maxSteps: 50 });

      if (guardrails.isCompleted()) {
        summary = extractSummaryFromText(result.text) ?? "Done.";
      } else if (guardrails.getFailReason()) {
        agentFailed = true;
        summary = guardrails.getFailReason() ?? "Task could not be completed.";
      } else {
        agentFailed = true;
        summary =
          "The task did not reach a conclusion within the allowed steps.";
      }
    } catch (agentError) {
      agentFailed = true;
      summary =
        agentError instanceof Error
          ? agentError.message
          : "An unexpected error occurred during the browser task.";
    }

    // Workflow save path — only on success.
    if (!agentFailed) {
      if (args.recoveryContext) {
        const recovered = await trySaveRecoveredWorkflow({
          recovery: args.recoveryContext,
          userGoal: args.userGoal,
          summary,
          recorder,
          stagehand: session.stagehand,
          ctx: args.ctx,
        });
        workflowId = recovered?.workflowId;
        newVersionNumber = recovered?.versionNumber;
      } else {
        workflowId = await trySaveWorkflow({
          userGoal: args.userGoal,
          userId: args.userId,
          summary,
          recorder,
          stagehand: session.stagehand,
          ctx: args.ctx,
        });

        // Persist session cookies for the platform we ran on.
        if (args.platformDomain) {
          await persistSession({
            userId: args.userId,
            platformDomain: args.platformDomain,
            context: sessionCtx,
          }).catch(() => ({ saved: false }));
        }
      }
    }

    return {
      ok: !agentFailed,
      summary,
      workflowId,
      newVersionNumber,
      sessionId: session.sessionId,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    if (ownsSession) {
      try {
        await session.stagehand.close();
      } catch {
        // Non-fatal — session may have already expired.
      }

      args.ctx.emit({
        kind: "live-view",
        sessionId: session.sessionId,
        url: session.liveViewUrl,
        status: "closed",
      });
    }
  }
}

function buildRecoveryPrompt(args: {
  userGoal: string;
  recovery: RecoveryContext;
}): string {
  const { userGoal, recovery } = args;
  const completed = (recovery.workflow.steps as WorkflowStep[]).slice(
    0,
    recovery.failedStepIndex
  );
  const failed = (recovery.workflow.steps as WorkflowStep[])[
    recovery.failedStepIndex
  ];
  const remaining = (recovery.workflow.steps as WorkflowStep[]).slice(
    recovery.failedStepIndex + 1
  );

  const completedList =
    completed.length > 0
      ? completed.map((s, i) => `${i + 1}. ${s.description}`).join("\n")
      : "  (none — failure was on the first step)";

  const remainingList =
    remaining.length > 0
      ? remaining
          .map(
            (s, i) => `${i + recovery.failedStepIndex + 2}. ${s.description}`
          )
          .join("\n")
      : "  (none — the failed step was the last step)";

  const bindingLines = Object.entries(recovery.partialBindings)
    .map(([name, value]) => `- ${name}: ${truncateBinding(value)}`)
    .join("\n");
  const bindingsBlock = bindingLines.length > 0 ? bindingLines : "  (none)";

  return `USER GOAL: ${userGoal}

You are recovering a partially-completed workflow. The system was replaying a known
workflow but encountered an issue at step ${recovery.failedStepIndex + 1}. The browser
is currently at: ${recovery.currentUrl}

Steps that have already completed:
${completedList}

The step that failed (intent only — selectors no longer apply):
> ${failed?.description ?? "(unknown)"}

Remaining steps from the original plan:
${remainingList}

Some bindings from earlier steps are available:
${bindingsBlock}

Continue from where the previous attempt failed. Use the available tools to complete
the remaining work. Do not re-run completed steps. The page is already in the state
the prior steps left it in.

Call complete(summary) when done, or fail(reason) if you cannot proceed.`;
}

function truncateBinding(value: unknown): string {
  const str = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return str.length > 50 ? `${str.slice(0, 50)}…` : str;
}

async function trySaveRecoveredWorkflow(args: {
  recovery: RecoveryContext;
  userGoal: string;
  summary: string;
  recorder: Recorder;
  stagehand: V3;
  ctx: ToolContext;
}): Promise<{ workflowId: string; versionNumber: number } | undefined> {
  const { recovery, userGoal, summary, recorder, stagehand, ctx } = args;
  const actions = recorder.getActions();

  if (actions.length === 0) {
    ctx.emit({
      kind: "log",
      level: "warn",
      message: "Self-heal completed with zero recorded actions — not saving.",
    });
    return undefined;
  }

  try {
    // Validate the recovered run's final state before promoting a new version.
    const pageSnapshot = await capturePageSnapshot(stagehand);
    const page = stagehand.context.activePage();
    const finalUrl = page ? await page.url() : "";

    const navigationChain = (recovery.workflow.steps as WorkflowStep[])
      .slice(0, recovery.failedStepIndex)
      .filter((s) => s.type === "navigate" && s.url)
      .map((s) => s.url ?? "");
    const recoveredNavs = actions
      .filter(
        (a): a is Extract<typeof a, { kind: "navigate" }> =>
          a.kind === "navigate"
      )
      .map((a) => a.url);

    const validation = await validate({
      userGoal,
      finalUrl,
      pageSnapshot,
      recordedSummary: summary,
      navigationChain: [...navigationChain, ...recoveredNavs],
      ctx,
    });

    if (
      !validation.valid ||
      validation.confidence < config.validationThreshold
    ) {
      ctx.emit({
        kind: "log",
        level: "warn",
        message: `Self-heal validation failed (${validation.reason}). Workflow not updated.`,
      });
      return undefined;
    }

    // Sanitize the recovered actions only — the preserved steps already exist.
    const sanitized = await sanitize({ userGoal, actions, ctx });

    if (sanitized.steps.length === 0) {
      ctx.emit({
        kind: "log",
        level: "warn",
        message:
          "Self-heal sanitizer produced no steps — workflow not updated.",
      });
      return undefined;
    }

    const preservedSteps = (recovery.workflow.steps as WorkflowStep[]).slice(
      0,
      recovery.failedStepIndex
    );

    const inserted = await persistRecoveredWorkflow({
      original: recovery.workflow,
      preservedSteps,
      recoveredSteps: sanitized.steps,
      recoveredVariables: sanitized.variables,
    });

    ctx.emit({
      kind: "workflow-updated",
      workflowId: inserted.id,
      versionNumber: inserted.versionNumber,
    });

    return { workflowId: inserted.id, versionNumber: inserted.versionNumber };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.emit({
      kind: "log",
      level: "warn",
      message: `Workflow update failed (non-fatal): ${message}`,
    });
    return undefined;
  }
}

async function trySaveWorkflow(args: {
  userGoal: string;
  userId: string;
  summary: string;
  recorder: Recorder;
  stagehand: import("@browserbasehq/stagehand").V3;
  ctx: ToolContext;
}): Promise<string | undefined> {
  const { userGoal, userId, summary, recorder, stagehand, ctx } = args;
  const actions = recorder.getActions();

  if (actions.length === 0) {
    return undefined;
  }

  const log = (msg: string) => {
    // TEMP_WORKFLOW_SAVE_DEBUG: trace the discovery → save path.
    console.log("[WORKFLOW_SAVE]", msg);
    ctx.emit({ kind: "log", level: "info", message: msg });
  };

  try {
    log(`Attempting workflow save — ${actions.length} recorded actions`);

    // 1. Capture page snapshot (browser is still alive here).
    const pageSnapshot = await capturePageSnapshot(stagehand);
    const page = stagehand.context.activePage();
    const finalUrl = page ? await page.url() : "";

    log(
      `Captured snapshot — finalUrl: "${finalUrl}", title: "${pageSnapshot.pageTitle}"`
    );

    // Build a navigation chain so the validator can reason about goals that
    // legitimately navigate away from the starting site (e.g. "open the article").
    const navigationChain = actions
      .filter(
        (a): a is Extract<typeof a, { kind: "navigate" }> =>
          a.kind === "navigate"
      )
      .map((a) => a.url);

    // 2. Validate that the goal was actually achieved.
    const validation = await validate({
      userGoal,
      finalUrl,
      pageSnapshot,
      recordedSummary: summary,
      navigationChain,
      ctx,
    });

    log(
      `Validation result — valid: ${validation.valid}, confidence: ${validation.confidence.toFixed(2)} (threshold: ${config.validationThreshold}), reason: ${validation.reason}`
    );

    if (
      !validation.valid ||
      validation.confidence < config.validationThreshold
    ) {
      log("Workflow NOT saved — validation gate failed");
      return undefined;
    }

    // 3. Sanitize: convert recorded actions → WorkflowSteps + variable manifest.
    const sanitized = await sanitize({ userGoal, actions, ctx });

    log(
      `Sanitizer result — ${sanitized.steps.length} steps, domain: "${sanitized.targetDomain}", intent: "${sanitized.intentDescription}"`
    );

    if (sanitized.steps.length === 0 || !sanitized.targetDomain) {
      log("Workflow NOT saved — empty steps or no targetDomain");
      return undefined;
    }

    // 4. Persist the workflow.
    const workflow = await saveWorkflow({
      name: sanitized.intentDescription.slice(0, 120),
      intentDescription: sanitized.intentDescription,
      targetDomain: sanitized.targetDomain,
      additionalDomains: sanitized.additionalDomains,
      steps: sanitized.steps,
      variables: sanitized.variables,
      createdByUserId: userId,
    });

    log(`Workflow SAVED — id: ${workflow.id}`);

    ctx.emit({
      kind: "workflow-saved",
      workflowId: workflow.id,
      trustLevel: "unverified",
    });

    return workflow.id;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    console.error("[WORKFLOW_SAVE] EXCEPTION", message, stack);
    ctx.emit({
      kind: "log",
      level: "warn",
      message: `Workflow save failed (non-fatal): ${message}`,
    });
    return undefined;
  }
}

function extractSummaryFromText(text: string | undefined): string | null {
  if (!text) {
    return null;
  }
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 500) : null;
}
