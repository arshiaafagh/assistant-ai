import type { V3 } from "@browserbasehq/stagehand";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import {
  type CredentialInjector,
  MissingCredentialError,
} from "@/lib/browser-control/credentials/inject";
import { promptUserForCredentials } from "@/lib/browser-control/credentials/prompt";
import type { Recorder } from "@/lib/browser-control/discovery/recorder";
import {
  CaptchaPromptTimeoutError,
  MfaPromptTimeoutError,
} from "@/lib/browser-control/errors";
import type { Guardrails } from "@/lib/browser-control/orchestration/guardrails";
import {
  awaitContinue,
  consumeOneTimeCode,
} from "@/lib/browser-control/orchestration/pending-events";
import { buildSubToolWrapper } from "@/lib/browser-control/orchestration/sub-tools";
import type { BrowserPage } from "@/lib/browser-control/replay/selectors";
import type { ToolContext } from "@/lib/tools/types";

/**
 * Builds the Mastra tool set for the browser orchestrator agent.
 *
 * Phase 1 includes: browser_navigate, browser_act, browser_observe,
 * browser_extract, complete, fail.
 *
 * Phase 3 adds: credential_inject, request_user_code.
 * Phase 5 adds: code_execution, research, summarize sub-tool wrappers
 * (delegate to lib/tools/registry catalog tools).
 */
export type OrchestratorToolDeps = {
  stagehand: V3;
  recorder: Recorder;
  ctx: ToolContext;
  guardrails: Guardrails;
  /**
   * Phase 3: credential injector + platform domain. The agent calls
   * `credential_inject` with field type + selector only; values never enter
   * its prompt or tool args.
   */
  credentials?: {
    injector: CredentialInjector;
    platformDomain: string;
    userId: string;
  };
};

export function buildOrchestratorTools(deps: OrchestratorToolDeps) {
  return {
    browser_navigate: createTool({
      id: "browser_navigate",
      description: "Navigate to a URL.",
      inputSchema: z.object({
        url: z.string().url(),
      }),
      execute: async (input) => {
        deps.guardrails.assertCanAct();
        const page = deps.stagehand.context.activePage();
        if (!page) {
          throw new Error(
            "browser_navigate: no active page on Stagehand context"
          );
        }
        await page.goto(input.url, { waitUntil: "load" });
        deps.recorder.record({
          kind: "navigate",
          url: input.url,
          timestamp: Date.now(),
        });
        deps.ctx.emit({
          kind: "browser-action",
          action: `Navigate to ${input.url}`,
          result: "ok",
        });
        return { ok: true };
      },
    }),

    browser_act: createTool({
      id: "browser_act",
      description:
        "Execute one natural-language action on the browser (click, fill, select, scroll). NEVER pass credentials — use credential_inject for any sensitive fields.",
      inputSchema: z.object({
        instruction: z.string(),
        reasoning: z.string(),
      }),
      execute: async (input) => {
        deps.guardrails.assertCanAct();
        deps.ctx.emit({ kind: "thinking", intent: input.reasoning });
        const action = await deps.stagehand.act(input.instruction);
        deps.recorder.record({
          kind: "act",
          instruction: input.instruction,
          action:
            action as unknown as import("@/lib/browser-control/discovery/recorder").StagehandAction,
          timestamp: Date.now(),
        });
        deps.ctx.emit({
          kind: "browser-action",
          action: input.instruction,
          result: "ok",
        });
        return { ok: true, action };
      },
    }),

    browser_observe: createTool({
      id: "browser_observe",
      description:
        "Inspect the page and list possible next actions for a given instruction. Use this BEFORE acting when you are unsure what to do.",
      inputSchema: z.object({
        instruction: z.string(),
      }),
      execute: async (input) => {
        const result = await deps.stagehand.observe(input.instruction);
        return { suggestions: result };
      },
    }),

    browser_extract: createTool({
      id: "browser_extract",
      description:
        "Extract structured data from the current page. Bind the output to a name for later reference.",
      inputSchema: z.object({
        instruction: z.string(),
        bindingName: z.string(),
      }),
      execute: async (input) => {
        deps.guardrails.assertCanAct();
        const result = await deps.stagehand.extract(input.instruction);
        deps.recorder.record({
          kind: "extract",
          instruction: input.instruction,
          schema: undefined,
          result,
          bindingName: input.bindingName,
          timestamp: Date.now(),
        });
        return { binding: input.bindingName, result };
      },
    }),

    complete: createTool({
      id: "complete",
      description: "Declare the goal achieved. Provide a one-sentence summary.",
      inputSchema: z.object({
        summary: z.string(),
      }),
      execute: (input) => {
        deps.guardrails.signalComplete();
        return Promise.resolve({ ok: true, summary: input.summary });
      },
    }),

    fail: createTool({
      id: "fail",
      description: "Declare the goal cannot be achieved. Provide the reason.",
      inputSchema: z.object({
        reason: z.string(),
      }),
      execute: (input) => {
        deps.guardrails.signalFail(input.reason);
        return Promise.resolve({ ok: false, reason: input.reason });
      },
    }),

    // ── Phase 3 ────────────────────────────────────────────────────────────
    // credential_inject: the agent identifies WHICH field to fill and on
    // WHICH selector. The value is loaded from the vault and injected via
    // raw page.fill() inside the injector. The agent never sees the value.
    credential_inject: createTool({
      id: "credential_inject",
      description:
        "Inject a stored credential into a form field on the current page. Use ONLY this tool for any password, username, OTP, or sensitive value — never browser_act with such values. Returns success/fail only.",
      inputSchema: z.object({
        field: z.enum(["username", "password", "totp", "custom"]),
        customKey: z.string().optional(),
        selector: z.string(),
        fallbacks: z.array(z.string()).default([]),
        reasoning: z.string(),
      }),
      execute: async (input) => {
        deps.guardrails.assertCanAct();
        if (!deps.credentials) {
          return { ok: false, reason: "no-credentials-configured" };
        }
        const page = deps.stagehand.context.activePage() as
          | BrowserPage
          | undefined;
        if (!page) {
          return { ok: false, reason: "no-active-page" };
        }
        deps.ctx.emit({ kind: "thinking", intent: input.reasoning });
        const creds = deps.credentials;
        const tryFill = () =>
          creds.injector.fillByField({
            field: input.field,
            customKey: input.customKey,
            selector: input.selector,
            fallbacks: input.fallbacks ?? [],
            platform: creds.platformDomain,
            page,
          });

        try {
          try {
            await tryFill();
          } catch (err) {
            if (err instanceof MissingCredentialError) {
              await promptUserForCredentials({
                platform: creds.platformDomain,
                userId: creds.userId,
                ctx: deps.ctx,
              });
              await tryFill();
            } else {
              throw err;
            }
          }

          deps.recorder.record({
            kind: "credential_fill",
            field: input.field,
            customKey: input.customKey,
            selector: input.selector,
            platform: creds.platformDomain,
            timestamp: Date.now(),
          });
          deps.ctx.emit({
            kind: "browser-action",
            action: `Inject ${input.field} credential`,
            result: "ok",
          });
          return { ok: true };
        } catch (err) {
          const reason = err instanceof Error ? err.name : "fill-failed";
          deps.ctx.emit({
            kind: "browser-action",
            action: `Inject ${input.field} credential`,
            result: "failed",
          });
          return { ok: false, reason };
        }
      },
    }),

    // ── Phase 5 ────────────────────────────────────────────────────────────
    // Sub-tool wrappers — call existing OI catalog tools mid-workflow.
    // The agent supplies a structured `input` matching the catalog tool's
    // own Zod schema. Outputs may be bound to a name and referenced by
    // later steps via {{bindingName}}.
    code_execution: buildSubToolWrapper("code-execution", {
      ctx: deps.ctx,
      recorder: deps.recorder,
      guardrails: deps.guardrails,
    }),
    research: buildSubToolWrapper("research", {
      ctx: deps.ctx,
      recorder: deps.recorder,
      guardrails: deps.guardrails,
    }),
    summarize: buildSubToolWrapper("summarize", {
      ctx: deps.ctx,
      recorder: deps.recorder,
      guardrails: deps.guardrails,
    }),

    // ── Phase 7 ────────────────────────────────────────────────────────────
    // request_user_code: blocks for an MFA / OTP code, then injects it via
    // the credential injector. The agent passes the FIELD selector — the
    // value never enters the agent's prompt, tool args, or response payload.
    request_user_code: createTool({
      id: "request_user_code",
      description:
        "Request a one-time code from the user (MFA / SMS / authenticator) and fill it into the supplied input field. The user types the code into the chat panel; you never see it. Returns { ok: true } on success.",
      inputSchema: z.object({
        reason: z.string(),
        selector: z.string(),
        fallbacks: z.array(z.string()).default([]),
      }),
      execute: async (input) => {
        deps.guardrails.assertCanAct();
        if (!deps.credentials) {
          return { ok: false, reason: "no-credentials-configured" };
        }
        const page = deps.stagehand.context.activePage() as
          | BrowserPage
          | undefined;
        if (!page) {
          return { ok: false, reason: "no-active-page" };
        }

        // Emit a user-input-required event so the chat panel renders an
        // input field for the code. The value comes back via the
        // /api/browser-control/mfa-code route, never via the agent loop.
        deps.ctx.emit({
          kind: "user-input-required",
          runId: deps.ctx.runId,
          fields: [
            {
              name: "mfa-code",
              type: "text",
              label: input.reason,
              required: true,
            },
          ],
        });

        try {
          const code = await consumeOneTimeCode({
            runId: deps.ctx.runId,
          });
          await deps.credentials.injector.fillOneTimeCode({
            code,
            selector: input.selector,
            page,
          });
          // Record as a credential_fill so replay re-prompts on subsequent
          // runs (one-time codes can't be cached).
          deps.recorder.record({
            kind: "credential_fill",
            field: "totp",
            selector: input.selector,
            platform: deps.credentials.platformDomain,
            timestamp: Date.now(),
          });
          deps.ctx.emit({
            kind: "browser-action",
            action: "Inject one-time code",
            result: "ok",
          });
          return { ok: true };
        } catch (err) {
          if (err instanceof Error && err.message.includes("timed out")) {
            throw new MfaPromptTimeoutError();
          }
          const reason = err instanceof Error ? err.name : "fill-failed";
          deps.ctx.emit({
            kind: "browser-action",
            action: "Inject one-time code",
            result: "failed",
          });
          return { ok: false, reason };
        }
      },
    }),

    // request_user_action: pauses for a user click-Continue acknowledgement.
    // Used for CAPTCHA challenges where the user solves the challenge in the
    // live-view iframe and then signals the agent to proceed.
    request_user_action: createTool({
      id: "request_user_action",
      description:
        "Pause the run and ask the user to take an action in the live browser (e.g. solve a CAPTCHA, accept a cookie banner). The user clicks 'Continue' in the chat panel when done. Returns { ok: true } when the user signals continue.",
      inputSchema: z.object({
        reason: z.string(),
      }),
      execute: async (input) => {
        deps.guardrails.assertCanAct();
        deps.ctx.emit({
          kind: "user-action-required",
          reason: input.reason,
        });
        try {
          await awaitContinue({ runId: deps.ctx.runId });
          deps.ctx.emit({
            kind: "browser-action",
            action: `User completed: ${input.reason}`,
            result: "ok",
          });
          return { ok: true };
        } catch (err) {
          if (err instanceof Error && err.message.includes("timed out")) {
            throw new CaptchaPromptTimeoutError();
          }
          throw err;
        }
      },
    }),
  };
}

export type OrchestratorTools = ReturnType<typeof buildOrchestratorTools>;
