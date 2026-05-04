# 04 — Tier 1: Hand-Authored Workflows

Hand-authored workflows are TypeScript modules committed to the repo. They are written by OI engineers/admins for high-frequency tasks where determinism matters. They run with raw Playwright against a Browserbase session.

**They cannot be created or edited from the chat UI or any admin interface.** Source-controlled only.

---

## File layout

```
lib/browser-control/hand-authored/
├── registry.ts       # registers all hand-authored workflows
├── types.ts          # HandAuthoredWorkflow type
└── workflows/
    ├── _example.ts   # generic illustrative example (kept in repo)
    └── *.ts          # one file per workflow, kebab-case filename
```

Each workflow file exports a single `HandAuthoredWorkflow` value. The registry imports them all at module load and exposes a `match()` method.

---

## The `HandAuthoredWorkflow` type

```ts
// lib/browser-control/hand-authored/types.ts

import type { Page } from "@playwright/test";
import type { z } from "zod";
import type { CredentialInjector } from "@/lib/browser-control/credentials/inject";
import type { ToolContext } from "@/lib/tools/types";
import type { ResolvedVariables } from "@/lib/browser-control/types";

export type HandAuthoredWorkflow<TInput extends z.ZodTypeAny = z.ZodTypeAny> = {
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
   * Implementations are typically a regex or keyword check on the intent sentence.
   */
  intentMatcher: (input: { intentSentence: string }) => boolean;

  /** One-line description used by the matcher for logging. */
  intentDescription: string;

  /** Variable manifest. Same shape as Tier 2 workflows. */
  variables: VariableDef[];

  /** Zod schema for the resolved variable values passed into `run`. */
  inputSchema: TInput;

  /**
   * The actual workflow body. Receives:
   * - `page`: a Playwright Page attached to the live Browserbase session.
   * - `vars`: resolved variable values (already type-checked against inputSchema).
   * - `creds`: credential injector — the ONLY way credentials enter the page.
   * - `ctx`: tool context for emitting progress events.
   *
   * Throw on failure. Do not catch and swallow — the runner expects throws.
   */
  run: (args: {
    page: Page;
    vars: z.infer<TInput>;
    creds: CredentialInjector;
    ctx: ToolContext;
  }) => Promise<HandAuthoredResult>;
};

export type HandAuthoredResult = {
  /** Optional summary returned to the chat (e.g., "Listing #12345 uploaded"). */
  summary?: string;
  /** Optional structured output (e.g., extracted IDs, URLs). */
  data?: unknown;
};

export type VariableDef = {
  // re-exported from lib/browser-control/types.ts
};
```

---

## The registry

```ts
// lib/browser-control/hand-authored/registry.ts

import type { HandAuthoredWorkflow } from "./types";
import { exampleWorkflow } from "./workflows/_example";
// import each new workflow here:
// import { mlsUploadListing } from "./workflows/mls-upload-listing";

const workflows: HandAuthoredWorkflow[] = [
  exampleWorkflow,
  // mlsUploadListing,
];

export const handAuthoredRegistry = {
  match(input: { targetDomain: string; intentSentence: string }) {
    return (
      workflows.find(
        (w) =>
          w.targetDomain === input.targetDomain &&
          w.intentMatcher({ intentSentence: input.intentSentence })
      ) ?? null
    );
  },
  byId(id: string) {
    return workflows.find((w) => w.id === id) ?? null;
  },
  list() {
    return [...workflows];
  },
};
```

Adding a new hand-authored workflow is a three-line change: import + insert into the array. No build step, no codegen, no DB row to create. The registry is loaded once on cold start.

---

## The runner

`lib/browser-control/hand-authored/runner.ts` executes a matched workflow:

```ts
import { z } from "zod";
import type { HandAuthoredWorkflow } from "./types";

export async function runHandAuthored(args: {
  workflow: HandAuthoredWorkflow;
  rawInput: Record<string, unknown>;
  page: Page;
  creds: CredentialInjector;
  ctx: ToolContext;
}) {
  const { workflow, rawInput, page, creds, ctx } = args;

  // Validate variable input against the workflow's schema.
  const vars = workflow.inputSchema.parse(rawInput);

  // Wrap the run in a single ctx.step so the UI gets progress.
  return ctx.step(
    {
      id: `tier1-${workflow.id}`,
      title: workflow.name,
      detail: workflow.intentDescription,
    },
    async () => {
      const result = await workflow.run({ page, vars, creds, ctx });
      return result;
    }
  );
}
```

The runner is deliberately thin. Hand-authored workflows handle their own internal step structure and progress emission via `ctx.emit(...)` and `ctx.step(...)`.

---

## Generic example workflow

```ts
// lib/browser-control/hand-authored/workflows/_example.ts

import { z } from "zod";
import type { HandAuthoredWorkflow } from "../types";

const inputSchema = z.object({
  targetItem: z.string(),
  notes: z.string().optional(),
});

export const exampleWorkflow: HandAuthoredWorkflow<typeof inputSchema> = {
  id: "_example",
  name: "Example workflow",
  targetDomain: "example.com",
  intentDescription: "demonstrates the hand-authored workflow contract",
  variables: [
    { name: "targetItem", type: "text", description: "Item to search for", required: true },
    { name: "notes", type: "text", description: "Optional notes to add", required: false },
  ],
  inputSchema,
  intentMatcher: ({ intentSentence }) =>
    /search.*example/i.test(intentSentence),

  async run({ page, vars, creds, ctx }) {
    await ctx.step({ id: "navigate", title: "Open example.com" }, async () => {
      await page.goto("https://example.com", { waitUntil: "domcontentloaded" });
    });

    await ctx.step({ id: "login", title: "Log in" }, async () => {
      // Credentials NEVER touch any AI surface. The injector fills directly via
      // raw page.fill() with the value from the encrypted vault.
      await creds.fillUsername({ selector: "[name='username']", platform: "example.com" });
      await creds.fillPassword({ selector: "[name='password']", platform: "example.com" });
      await page.click("[type='submit']");
      await page.waitForURL(/\/dashboard/);
    });

    await ctx.step({ id: "search", title: "Search" }, async () => {
      await page.fill("[name='q']", vars.targetItem);
      await page.click("[type='submit']");
    });

    if (vars.notes) {
      await ctx.step({ id: "notes", title: "Add notes" }, async () => {
        await page.fill("[name='notes']", vars.notes!);
        await page.click("button:has-text('Save')");
      });
    }

    return { summary: `Searched for "${vars.targetItem}"` };
  },
};
```

---

## Conventions for new hand-authored workflows

1. **One workflow per file.** Filename matches `id`.
2. **Always declare `inputSchema` with Zod.** This is the contract between variable resolution and the workflow body.
3. **Wrap meaningful units of work in `ctx.step(...)`.** The chat UI surfaces these directly.
4. **Never hardcode credentials.** Always go through `creds.fillUsername` / `creds.fillPassword` / `creds.fillCustom`. See [08-credentials-and-sessions.md](./08-credentials-and-sessions.md).
5. **Throw on failure.** Don't return `{ ok: false }` — the runner expects unhandled exceptions to signal failure.
6. **Selectors should be specific and stable.** Prefer `data-testid`, `aria-label`, or `name` attributes over class chains. Use Playwright's role-based locators (`getByRole`, `getByLabel`) for accessibility-tagged sites.
7. **Avoid `page.waitForTimeout(...)`.** Use `waitForSelector`, `waitForURL`, or `waitForLoadState`.
8. **Only call OI catalog tools via `ctx`.** If a hand-authored workflow needs to call `code-execution` mid-run, it goes through Mastra (see [07-mastra-orchestration.md](./07-mastra-orchestration.md)). Do not import the catalog tool directly.

---

## Calling sub-tools from a hand-authored workflow

Hand-authored workflows can call OI catalog tools mid-run. The pattern is to import a helper from the orchestration module:

```ts
import { callSubTool } from "@/lib/browser-control/orchestration/sub-tools";

const calc = await callSubTool({
  toolId: "code-execution",
  input: { task: "compute 5% of 850000" },
  ctx,
});
const commission = calc.data?.result; // typed by the sub-tool's contract
```

Sub-tool calls are recorded in `WorkflowRun` and surfaced in the UI. They run synchronously from the workflow's perspective.

---

## When to write a hand-authored workflow vs. let Tier 3 learn it

Write hand-authored when **all of these are true**:

- The platform is high-volume (≥ 50 runs/week across users).
- The platform is high-stakes (an error costs the user real money or time).
- The platform's UI is stable enough that maintenance burden is low.
- An engineer has time to write and test it.

Otherwise, let Tier 3 discover and Tier 2 cache it. Hand-authored workflows are a maintenance cost — only invest where the leverage is highest.

---

## Testing

Each hand-authored workflow should have a Playwright test under `tests/browser-control/hand-authored/<id>.test.ts` that:

1. Records or mocks a Browserbase session.
2. Provides synthetic input variables.
3. Executes the workflow.
4. Asserts the resulting page state and the returned summary/data.

The project's existing `playwright.config.ts` is reused — no new test runner.

> **Implementer note:** test infrastructure for live Browserbase runs is out of scope for this handoff. Mocking patterns may need to be added when the first hand-authored workflow lands. Open a follow-up task at that point.
