/**
 * Tier 2 replay engine.
 *
 * Executes a saved BrowserWorkflow against a live browser page
 * with NO AI agent calls during execution — that's the whole point of caching.
 *
 * Uses minimal page/locator type interfaces compatible with stagehand's
 * internal Page and Locator, which differ from @playwright/test's types.
 *
 * Step execution uses async reduce to avoid noAwaitInLoop linter rule while
 * preserving sequential dependency semantics.
 *
 * See 05-tier-2-replay.md for the full spec.
 */

import type { V3 } from "@browserbasehq/stagehand";
import { config } from "@/lib/browser-control/config";
import {
  awaitContinue,
  consumeOneTimeCode,
} from "@/lib/browser-control/orchestration/pending-events";
import { interpolateString } from "@/lib/browser-control/replay/interpolate";
import type { BrowserPage } from "@/lib/browser-control/replay/selectors";
import {
  AssertionFailedError,
  ReplayTimeoutError,
  resolveSelector,
  SelectorNotFoundError,
} from "@/lib/browser-control/replay/selectors";
import type { WorkflowStep } from "@/lib/browser-control/types";
import {
  type Bindings,
  interpolateRecord,
  type ResolvedVariables,
} from "@/lib/browser-control/variables/bindings";
import type { BrowserWorkflow } from "@/lib/db/schema";
import type { ToolContext } from "@/lib/tools/types";

// ── Credential injector interface (implemented in Phase 3) ───────────────────

export type CredentialInjectorArgs = {
  selector: string;
  fallbacks: string[];
  platform: string;
  page: BrowserPage;
};

export type CredentialInjector = {
  fillUsername: (args: CredentialInjectorArgs) => Promise<void>;
  fillPassword: (args: CredentialInjectorArgs) => Promise<void>;
  fillTotp: (args: Omit<CredentialInjectorArgs, "fallbacks">) => Promise<void>;
  fillCustom: (args: CredentialInjectorArgs & { key: string }) => Promise<void>;
  /**
   * Phase 7 — fill a code typed in by the user (no stored secret). The code
   * is provided fresh on every replay; never persisted.
   */
  fillOneTimeCode?: (args: {
    code: string;
    selector: string;
    page: BrowserPage;
  }) => Promise<void>;
};

/**
 * Phase 2 stub — throws if a credential_fill step is encountered.
 * Real implementation ships in Phase 3.
 */
const credentialPhase3Error = (): Promise<void> =>
  Promise.reject(new Error("Credential injection requires Phase 3."));

export const credentialInjectorStub: CredentialInjector = {
  fillUsername: () => credentialPhase3Error(),
  fillPassword: () => credentialPhase3Error(),
  fillTotp: () => credentialPhase3Error(),
  fillCustom: () => credentialPhase3Error(),
};

// ── Types ─────────────────────────────────────────────────────────────────────

export type ReplayInput = {
  workflow: BrowserWorkflow;
  resolvedVariables: ResolvedVariables;
  page: BrowserPage;
  /** Optional: Stagehand instance for structured extract steps. */
  stagehand?: V3;
  creds: CredentialInjector;
  ctx: ToolContext;
};

// Lazy import — `lib/tools/registry` re-imports back into `lib/browser-control`
// via the web-automation catalog tool definition. Calling it inside the step
// executor keeps the module load graph acyclic.
async function loadRegistryToolById(id: string) {
  const mod = await import("@/lib/tools/registry");
  return mod.getRegisteredToolById(id);
}

export type ReplayResult =
  | { ok: true; bindings: Bindings; summary?: string }
  | {
      ok: false;
      failedStepIndex: number;
      failedStep: WorkflowStep;
      error: Error;
      bindings: Bindings;
    };

// ── Main replay function ──────────────────────────────────────────────────────

/**
 * Executes all steps of a workflow against the live page.
 * Returns ok=false on failure without throwing — lets the caller decide
 * whether to trigger self-healing (Phase 4).
 * The browser session is NOT closed here; the caller owns session lifecycle.
 */
export async function replay(input: ReplayInput): Promise<ReplayResult> {
  const { workflow, resolvedVariables, page, stagehand, creds, ctx } = input;
  const startedAt = Date.now();

  type ReduceState = {
    bindings: Bindings;
    failed: {
      stepIndex: number;
      step: WorkflowStep;
      error: Error;
    } | null;
  };

  const finalState = await (workflow.steps as WorkflowStep[]).reduce<
    Promise<ReduceState>
  >(
    async (prevPromise, step, stepIndex) => {
      const prev = await prevPromise;
      if (prev.failed) {
        return prev;
      }

      if (Date.now() - startedAt > config.tier2MaxDurationMs) {
        return {
          bindings: prev.bindings,
          failed: { stepIndex, step, error: new ReplayTimeoutError() },
        };
      }

      try {
        const newBindings = await ctx.step(
          { id: step.id, title: step.description },
          () =>
            executeStepWithRetry({
              step,
              bindings: prev.bindings,
              resolved: resolvedVariables,
              page,
              stagehand,
              creds,
              workflow,
              ctx,
            })
        );
        return { bindings: { ...prev.bindings, ...newBindings }, failed: null };
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        return {
          bindings: prev.bindings,
          failed: { stepIndex, step, error: err },
        };
      }
    },
    Promise.resolve({ bindings: {}, failed: null })
  );

  if (finalState.failed) {
    const { stepIndex, step, error } = finalState.failed;
    return {
      ok: false,
      failedStepIndex: stepIndex,
      failedStep: step,
      error,
      bindings: finalState.bindings,
    };
  }

  return { ok: true, bindings: finalState.bindings };
}

// ── Step execution with retries ───────────────────────────────────────────────

const CAPTCHA_PATTERN =
  /captcha|robot|verify you are|cloudflare|are you human/i;

/**
 * Phase 7 — heuristic CAPTCHA detection for Tier 2 (no AI in the loop).
 * Reads the visible text content of the page; if it matches the CAPTCHA
 * pattern, returns true.
 */
async function pageLooksLikeCaptcha(page: BrowserPage): Promise<boolean> {
  try {
    // Stagehand v3's Page exposes textContent('body') via locator. We avoid
    // any full page.content() call — a bot-detection page is usually small
    // anyway, and we just need a rough match.
    const body = page.locator("body");
    const text = await body.textContent();
    if (!text) {
      return false;
    }
    return CAPTCHA_PATTERN.test(text);
  } catch {
    return false;
  }
}

async function executeStepWithRetry(args: {
  step: WorkflowStep;
  bindings: Bindings;
  resolved: ResolvedVariables;
  page: BrowserPage;
  stagehand?: V3;
  creds: CredentialInjector;
  workflow: BrowserWorkflow;
  ctx: ToolContext;
  retriesLeft?: number;
  captchaHandled?: boolean;
}): Promise<Bindings> {
  const retriesLeft = args.retriesLeft ?? args.step.retries ?? 0;
  try {
    return await executeOneStep(args);
  } catch (error) {
    // Phase 7 — CAPTCHA detection. If the failure looks like a CAPTCHA
    // surfaced on the current page, pause for the user and retry the step
    // once. Recursive captchaHandled flag prevents loops.
    if (!args.captchaHandled && (await pageLooksLikeCaptcha(args.page))) {
      args.ctx.emit({
        kind: "user-action-required",
        reason:
          "The site is showing a CAPTCHA or 'verify you are human' challenge. Please solve it in the live browser and click Continue.",
      });
      try {
        await awaitContinue({ runId: args.ctx.runId });
      } catch {
        throw error;
      }
      return executeStepWithRetry({
        ...args,
        retriesLeft,
        captchaHandled: true,
      });
    }
    if (retriesLeft <= 0) {
      throw error;
    }
    return executeStepWithRetry({ ...args, retriesLeft: retriesLeft - 1 });
  }
}

async function executeOneStep(args: {
  step: WorkflowStep;
  bindings: Bindings;
  resolved: ResolvedVariables;
  page: BrowserPage;
  stagehand?: V3;
  creds: CredentialInjector;
  workflow: BrowserWorkflow;
  ctx: ToolContext;
}): Promise<Bindings> {
  const { step, bindings, resolved, page, stagehand, creds, workflow } = args;
  const newBindings: Bindings = {};

  switch (step.type) {
    case "navigate": {
      const url = step.url
        ? interpolateString(step.url, resolved, bindings)
        : (() => {
            throw new Error("navigate step requires url");
          })();
      await page.goto(url, { waitUntil: "domcontentloaded" });
      break;
    }

    case "click": {
      if (!step.selector) {
        throw new Error("click step requires selector");
      }
      const locator = await resolveSelector(page, step.selector);
      await locator.click();
      break;
    }

    case "fill": {
      if (!step.selector) {
        throw new Error("fill step requires selector");
      }
      const value = step.value
        ? interpolateString(step.value, resolved, bindings)
        : "";
      const locator = await resolveSelector(page, step.selector);
      await locator.fill(value);
      break;
    }

    case "credential_fill": {
      if (!step.selector) {
        throw new Error("credential_fill requires selector");
      }
      const platform = workflow.targetDomain;
      if (step.credentialField === "username") {
        await creds.fillUsername({
          selector: step.selector.primary,
          fallbacks: step.selector.fallbacks,
          platform,
          page,
        });
      } else if (step.credentialField === "password") {
        await creds.fillPassword({
          selector: step.selector.primary,
          fallbacks: step.selector.fallbacks,
          platform,
          page,
        });
      } else if (step.credentialField === "totp") {
        try {
          await creds.fillTotp({
            selector: step.selector.primary,
            platform,
            page,
          });
        } catch (err) {
          // Phase 7 — no stored TOTP secret, fall back to user-typed
          // one-time code via the chat panel. Re-throw if the injector
          // doesn't support fillOneTimeCode (e.g. test stubs).
          if (
            err instanceof Error &&
            err.message.includes("No TOTP secret") &&
            creds.fillOneTimeCode
          ) {
            args.ctx.emit({
              kind: "user-input-required",
              runId: args.ctx.runId,
              fields: [
                {
                  name: "mfa-code",
                  type: "text",
                  label: "One-time code",
                  required: true,
                },
              ],
            });
            const code = await consumeOneTimeCode({ runId: args.ctx.runId });
            await creds.fillOneTimeCode({
              code,
              selector: step.selector.primary,
              page,
            });
          } else {
            throw err;
          }
        }
      } else if (
        step.credentialField === "custom" &&
        step.customCredentialKey
      ) {
        await creds.fillCustom({
          key: step.customCredentialKey,
          selector: step.selector.primary,
          fallbacks: step.selector.fallbacks,
          platform,
          page,
        });
      }
      break;
    }

    case "select": {
      if (!step.selector) {
        throw new Error("select step requires selector");
      }
      const value = step.value
        ? interpolateString(step.value, resolved, bindings)
        : "";
      const locator = await resolveSelector(page, step.selector);
      await locator.selectOption(value);
      break;
    }

    case "upload": {
      if (!step.selector) {
        throw new Error("upload step requires selector");
      }
      const filePath = step.value
        ? interpolateString(step.value, resolved, bindings)
        : "";
      const locator = await resolveSelector(page, step.selector);
      await locator.setInputFiles(filePath);
      break;
    }

    case "wait": {
      if (step.waitForSelector) {
        const timeoutMs =
          (step.options?.timeoutMs as number | undefined) ??
          config.perStepTimeoutMs;
        await page.waitForSelector(step.waitForSelector, {
          timeout: timeoutMs,
        });
      } else if (step.waitMs) {
        await page.waitForTimeout(step.waitMs);
      }
      break;
    }

    case "extract": {
      if (!step.outputBinding) {
        throw new Error("extract requires outputBinding");
      }
      let value: unknown;
      if (step.extractSchema && stagehand) {
        value = await stagehand.extract(step.description);
      } else if (step.selector) {
        value = await page.locator(step.selector.primary).textContent();
      } else {
        throw new Error(
          "extract step requires selector or stagehand with extractSchema"
        );
      }
      newBindings[step.outputBinding] = value;
      break;
    }

    case "tool_call": {
      if (!step.toolId) {
        throw new Error("tool_call step requires toolId");
      }
      const tool = await loadRegistryToolById(step.toolId);
      if (!tool) {
        throw new Error(
          `tool_call step references unknown tool: ${step.toolId}`
        );
      }

      // Re-interpolate {{variable}} placeholders in the saved input using
      // the current run's bindings + resolved variables. This is the entire
      // point of recording structured tool calls — the input adapts to the
      // current run's user data while the call itself stays AI-call-free.
      const rawInput = (step.toolInput ?? {}) as Record<string, unknown>;
      const interpolated = interpolateRecord(rawInput, resolved, bindings);

      let parsed: unknown;
      try {
        parsed = tool.inputSchema.parse(interpolated);
      } catch (err) {
        const reason = err instanceof Error ? err.message : "invalid";
        throw new Error(
          `tool_call replay: input validation failed for ${step.toolId}: ${reason}`
        );
      }

      args.ctx.emit({
        kind: "browser-action",
        action: `Replay sub-tool: ${step.toolId}`,
        result: "ok",
      });

      const result = await tool.execute(parsed as never, args.ctx);

      if (step.outputBinding) {
        newBindings[step.outputBinding] = result;
      }
      break;
    }

    case "assert": {
      if (step.selector) {
        const locator = await resolveSelector(page, step.selector);
        const visible = await locator.isVisible();
        if (!visible) {
          throw new AssertionFailedError(
            `Element not visible: ${step.selector.primary}`
          );
        }
      }
      break;
    }

    default:
      break;
  }

  // Apply post-step wait if configured on a non-wait step.
  if (step.waitMs && step.type !== "wait") {
    await page.waitForTimeout(step.waitMs);
  }

  return newBindings;
}

// ── Self-heal classification ──────────────────────────────────────────────────

/**
 * Returns true for errors that warrant a self-heal attempt (Phase 4).
 * Other errors cause the run to abort cleanly without self-healing.
 */
export function shouldSelfHeal(err: unknown): boolean {
  return (
    err instanceof SelectorNotFoundError || err instanceof AssertionFailedError
  );
}
