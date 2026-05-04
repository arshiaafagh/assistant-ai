/**
 * Tier 1 — hand-authored workflow types.
 *
 * Hand-authored workflows are TypeScript modules committed to the repo.
 * They run with raw Playwright against a Browserbase session and bypass the
 * AI orchestrator entirely. See 04-tier-1-hand-authored.md.
 *
 * They cannot be created or edited from the chat UI — source-controlled only.
 */

import type { Page } from "@playwright/test";
import type { z } from "zod";
import type { CredentialInjector } from "@/lib/browser-control/credentials/inject";
import type { VariableDef } from "@/lib/browser-control/types";
import type { ToolContext } from "@/lib/tools/types";

export type HandAuthoredResult = {
  /** Optional summary returned to the chat (e.g., "Listing #12345 uploaded"). */
  summary?: string;
  /** Optional structured output (e.g., extracted IDs, URLs). */
  data?: unknown;
};

export type HandAuthoredRunArgs<TVars> = {
  page: Page;
  vars: TVars;
  creds: CredentialInjector;
  ctx: ToolContext;
};

/**
 * Parameterized over the parsed-variable type rather than the raw Zod schema
 * so that concrete workflows (HandAuthoredWorkflow<{ targetItem: string }>)
 * can be stored in a registry typed as HandAuthoredWorkflow without running
 * into Zod's invariant generic plumbing.
 *
 * Concrete workflows are usually defined via defineHandAuthoredWorkflow(),
 * which encapsulates the storage-level variance erasure cleanly.
 */
export type HandAuthoredWorkflow<TVars = unknown> = {
  /** Stable id, kebab-case. Matches the filename. */
  id: string;

  /** Human-readable name shown in admin tooling. */
  name: string;

  /** Used for matching (see lib/browser-control/router.ts). */
  targetDomain: string;

  /** Domains the workflow may navigate to during execution. */
  additionalDomains?: string[];

  /**
   * Returns true if a given user goal is a match for this workflow.
   * Implementations are typically a regex or keyword check on the intent
   * sentence produced by the router's goal extraction step.
   */
  intentMatcher: (input: { intentSentence: string }) => boolean;

  /** One-line description used by the matcher and surfaced for logging. */
  intentDescription: string;

  /**
   * Variable manifest. Same shape as Tier 2 workflows so the surrounding
   * variable resolver can prompt the user for any missing inputs without
   * special-casing hand-authored workflows.
   */
  variables: VariableDef[];

  /** Zod schema for the resolved variable values passed into `run`. */
  inputSchema: z.ZodType<TVars>;

  /**
   * The actual workflow body. Receives:
   * - `page`: a Playwright Page attached to the live Browserbase session.
   * - `vars`: resolved variable values (already type-checked against inputSchema).
   * - `creds`: credential injector — the ONLY way credentials enter the page.
   * - `ctx`: tool context for emitting progress events.
   *
   * Throw on failure. Do not catch and swallow — the runner expects throws.
   */
  run: (args: HandAuthoredRunArgs<TVars>) => Promise<HandAuthoredResult>;
};

/**
 * Define a hand-authored workflow with full per-workflow type safety on
 * `vars` while erasing the generic parameter at the storage boundary.
 *
 * `HandAuthoredWorkflow<TVars>` is contravariantly incompatible with
 * `HandAuthoredWorkflow<unknown>` because TVars appears in `run`'s parameter
 * position. The registry stores entries as the unknown-parameterized base
 * type; this helper performs the unsound-but-controlled cast in one place
 * so call sites stay type-safe and grep-able.
 *
 * Soundness rationale: `inputSchema.parse(rawInput)` is the only producer
 * of `vars`, and it returns the exact TVars shape at runtime. The runner
 * never constructs a `vars` value out of thin air.
 */
export function defineHandAuthoredWorkflow<TVars>(
  workflow: HandAuthoredWorkflow<TVars>
): HandAuthoredWorkflow {
  return workflow as HandAuthoredWorkflow<unknown>;
}
