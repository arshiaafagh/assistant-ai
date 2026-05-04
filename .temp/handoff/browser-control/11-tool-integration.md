# 11 — Tool Integration

This document describes how Browser Control becomes a registered tool in OI's chat catalog. It follows the existing pattern in `lib/tools/README.md` exactly. **Read that file before reading this one.**

The tool's id is `web-automation`. It is the user-facing handle that the chat model sees and calls.

---

## Files to add or change

### Add: `lib/tools/definitions/web-automation.ts`

The catalog tool definition. This file is a **thin wrapper** — all real logic lives under `lib/browser-control/`. The tool just delegates.

```ts
import { z } from "zod";
import type { Tool } from "../types";
import { runWebAutomation } from "@/lib/browser-control";

export const webAutomationTool: Tool<
  z.ZodObject<{
    goal: z.ZodString;
    targetHints: z.ZodOptional<z.ZodArray<z.ZodString>>;
  }>
> = {
  id: "web-automation",
  name: "Web automation",
  description:
    "Executes tasks on websites: logs in, navigates, fills forms, uploads files, downloads results. Learns reusable workflows over time.",
  whenToUse:
    "Use when the user asks OI to perform a task on a specific website or platform that requires opening a browser. Examples: 'log into X and submit Y', 'upload Z to portal A', 'order N from store B', 'check status on dashboard C'. Do NOT use for general research or pulling content from public pages — use the research tool for that. Do NOT use when the user is asking how to do something themselves.",
  category: "automation",
  tier: "browser-use",
  inputSchema: z.object({
    goal: z
      .string()
      .min(1)
      .describe(
        "The task to execute, written as a directive. Include the target website or platform and any data the task needs. Do NOT include credentials — the system manages those separately."
      ),
    targetHints: z
      .array(z.string())
      .optional()
      .describe(
        "Optional hints about the target platform when the goal is ambiguous, e.g. ['trapmls.com'] or ['quickbooks online']."
      ),
  }),
  execute: async (input, ctx) => {
    return runWebAutomation(input, ctx);
  },
};
```

### Change: `lib/tools/registry.ts`

Add the import and the registry entry:

```ts
import { webAutomationTool } from "./definitions/web-automation";

const tools: AnyTool[] = [
  // existing tools...
  webAutomationTool,
];

// Also add: export function getRegisteredToolById(id: string): AnyTool | undefined.
// This is consumed by the orchestrator's sub-tool wrapper (see 07-mastra-orchestration.md).
export function getRegisteredToolById(id: string): AnyTool | undefined {
  return tools.find((t) => t.id === id);
}
```

### Change: `lib/tools/manifest.ts`

Add the matching client-safe entry:

```ts
{
  id: "web-automation",
  name: "Web automation",
  category: "automation",
  tier: "browser-use",
}
```

### Add: `lib/browser-control/index.ts`

The single entry point that the catalog tool calls. Hides everything else.

```ts
import type { ToolContext } from "@/lib/tools/types";
import type { z } from "zod";
import { route } from "./router";
import { runHandAuthored } from "./hand-authored/runner";
import { replay } from "./replay/engine";
import { discover } from "./discovery";
import { resolveVariables } from "./variables/resolver";
import { setupSession, teardownSession } from "./browser/browserbase-client";
import { buildCredentialInjector } from "./credentials/inject";
import { restoreSession } from "./sessions/restore";
import { persistSession } from "./sessions/persist";
import { recordRun } from "./persistence/runs";
import { mastra } from "@/lib/mastra";
import type { webAutomationTool } from "@/lib/tools/definitions/web-automation";

type Input = z.infer<typeof webAutomationTool.inputSchema>;

export async function runWebAutomation(
  input: Input,
  ctx: ToolContext
): Promise<{ ok: boolean; summary: string; workflowId?: string }> {
  const userId = ctx.session.user.id;
  const startedAt = Date.now();

  // 1. Route.
  const decision = await route({ goal: input.goal, userId, ctx });

  // 2. Setup the browser session.
  const session = await setupSession({ userId });
  ctx.emit({ kind: "live-view", sessionId: session.id, url: session.liveViewUrl, status: "open" });

  const creds = buildCredentialInjector({ userId });

  try {
    // 3. Restore session cookies (best effort).
    if (decision.tier !== 3) {
      const platformDomain = decision.workflow.targetDomain;
      await restoreSession({ userId, platformDomain, context: session.context });
    }

    // 4. Resolve variables (or skip for Tier 3 — the agent will infer them).
    const resolved =
      decision.tier === 3
        ? {}
        : await resolveVariables({
            workflow: decision.workflow,
            userGoal: input.goal,
            ctx,
          });

    // 5. Execute by tier.
    let result: { ok: boolean; summary?: string; workflowId?: string };
    if (decision.tier === 1) {
      const r = await runHandAuthored({
        workflow: decision.workflow,
        rawInput: resolved,
        page: session.page,
        creds,
        ctx,
      });
      result = { ok: true, summary: r.summary, workflowId: undefined };
    } else if (decision.tier === 2) {
      const r = await replay({
        workflow: decision.workflow,
        resolvedVariables: resolved,
        page: session.page,
        creds,
        ctx,
      });
      if (r.ok) {
        result = { ok: true, summary: r.summary, workflowId: decision.workflow.id };
      } else {
        // Self-heal — see 13-failure-recovery.md
        const healed = await discover({
          userGoal: input.goal,
          recoveryContext: {
            existingWorkflow: decision.workflow,
            failedStepIndex: r.failedStepIndex,
            partialBindings: r.bindings,
            session,
          },
          ctx,
          creds,
        });
        result = healed;
      }
    } else {
      const r = await discover({ userGoal: input.goal, ctx, creds, session });
      result = r;
    }

    // 6. Persist session for next run (best effort).
    if (result.ok) {
      const platformDomain =
        decision.tier === 3 ? extractPrimaryDomain(session.page.url()) : decision.workflow.targetDomain;
      if (platformDomain) {
        await persistSession({ userId, platformDomain, context: session.context });
      }
    }

    // 7. Record the run.
    await recordRun({
      workflowId: result.workflowId,
      userId,
      chatId: ctx.session.user ? null : null, // populated from ctx.session in real impl
      tier: String(decision.tier) as "1" | "2" | "3",
      outcome: result.ok ? "success" : "failed",
      goal: input.goal,
      browserbaseSessionId: session.id,
      durationMs: Date.now() - startedAt,
    });

    return {
      ok: result.ok,
      summary: result.summary ?? "Done",
      workflowId: result.workflowId,
    };
  } finally {
    await teardownSession(session);
    ctx.emit({ kind: "live-view", sessionId: session.id, url: session.liveViewUrl, status: "closed" });
  }
}
```

> The above is illustrative pseudocode in TypeScript form. Implementing agents should fill in details (error handling, chatId from ctx, etc.) but follow this structure.

---

## How the chat picks `web-automation`

The model picks tools based on `description` and `whenToUse`. The `whenToUse` text above is **deliberately specific** about boundaries:

- "do NOT use for general research" prevents collision with `research`.
- "do NOT use when the user is asking how to do something themselves" prevents using browser automation for explanations.

If the chat model is mis-routing to or from `web-automation`, tighten this string before adding new heuristics elsewhere.

---

## Tool category and tier mapping

In `lib/tools/types.ts`:

- `category: "automation"` — for color/visual treatment.
- `tier: "browser-use"` — for the existing tier-3 chat-side affordance (browser panel opens).

These are the OI catalog tier system, not the Browser Control internal tier system. See [01-architecture.md](./01-architecture.md) for the distinction.

---

## Required environment variables (for the catalog tool to function)

These must be present at runtime or `runWebAutomation` will throw on first call. Documented in detail in [12-config-and-guardrails.md](./12-config-and-guardrails.md).

- `BROWSERBASE_API_KEY`
- `BROWSERBASE_PROJECT_ID`
- `CREDENTIAL_ENCRYPTION_KEY` (32-byte hex)
- Anthropic / OpenAI keys via existing model router config (no new env vars for LLM access; the catalog reuses the project's model selection).

---

## Streaming UX expectations

The catalog tool's `execute` returns a JSON object. The model receives this and produces a final text response to the user. The browser panel and inline forms are driven by `ctx.emit(...)` events DURING execution, not by the return value.

This means:

- The chat shows live updates as the workflow runs.
- After `execute` returns, the model writes a brief summary like "Done. Listing #12345 uploaded."
- The full result object is available to the model for context but should not be regurgitated.

Match the existing pattern from `research.ts` and `code-execution.ts`.

---

## Data parts vs. tool result

Browser Control emits a number of `data-*` UI events that are not part of the tool's return value. The chat-side renderer must already accept these (extending the existing tool-progress reducer). Two data parts of note:

- `data-live-view`: payload `{ sessionId, url, status }`. Triggers the browser panel.
- `data-credential-required`: payload `{ platform, label, fields }`. Triggers the credential card.

These follow the AI SDK's UI message stream pattern. The existing chat route forwards data parts to the client without modification.

---

## Skill resolution (optional integration)

The existing tool-skill system (`lib/tools/skills/`) lets a tool inject markdown playbooks into its planning prompt. Browser Control could use this for platform-specific guidance:

```
tool-skills/web-automation-mls-portals/SKILL.md
```

A skill matched on `match_regex: "\\b(MLS|listing|realtor)\\b"` could attach guidance about MLS portal patterns. **Do not implement skills in v1.** Add them in a follow-up phase once we see which platform families dominate usage.

The relevant integration point in `lib/browser-control/discovery/index.ts`:

```ts
// FUTURE: Resolve and attach tool skills.
// const skills = await resolveToolSkills({ context: ctx, goal, toolId: "web-automation" });
// pass skills into orchestrator prompt
```

Leave a clearly-marked comment so the future work has a landing spot.

---

## Quick checklist

- [ ] `lib/tools/definitions/web-automation.ts` created (thin wrapper).
- [ ] `lib/tools/registry.ts` includes `webAutomationTool` and exports `getRegisteredToolById`.
- [ ] `lib/tools/manifest.ts` includes the manifest entry.
- [ ] `lib/browser-control/index.ts` exports `runWebAutomation`.
- [ ] Existing chat route renders new `data-*` events without crashing on unknown kinds.
- [ ] `whenToUse` text is specific enough that the model doesn't collide with `research` or `code-execution`.
- [ ] Required env vars are validated at import time of `lib/browser-control/config.ts`.
