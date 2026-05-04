/**
 * Tier 1 — hand-authored workflow runner.
 *
 * Thin wrapper around a HandAuthoredWorkflow that:
 *   1. Validates the raw input against the workflow's Zod inputSchema.
 *   2. Wraps the body in a single ctx.step so the chat UI gets a labelled
 *      progress entry for the overall run. Hand-authored workflows are free
 *      to emit additional ctx.step / ctx.emit calls inside.
 *   3. Surfaces unhandled exceptions to the caller — the runner does NOT
 *      catch errors. The caller (lib/browser-control/index.ts) decides
 *      whether to retry, deprecate, or report failure.
 *
 * See 04-tier-1-hand-authored.md.
 */

import type { Page } from "@playwright/test";
import type { CredentialInjector } from "@/lib/browser-control/credentials/inject";
import type {
  HandAuthoredResult,
  HandAuthoredWorkflow,
} from "@/lib/browser-control/hand-authored/types";
import type { ToolContext } from "@/lib/tools/types";

export function runHandAuthored<TVars>(args: {
  workflow: HandAuthoredWorkflow<TVars>;
  rawInput: Record<string, unknown>;
  page: Page;
  creds: CredentialInjector;
  ctx: ToolContext;
}): Promise<HandAuthoredResult> {
  const { workflow, rawInput, page, creds, ctx } = args;

  const vars = workflow.inputSchema.parse(rawInput);

  return ctx.step(
    {
      id: `tier1-${workflow.id}`,
      title: workflow.name,
      detail: workflow.intentDescription,
    },
    () => workflow.run({ page, vars, creds, ctx })
  );
}
