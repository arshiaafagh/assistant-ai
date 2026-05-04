# 07 — Mastra Orchestration

This document describes the Mastra agents and workflows that power Tier 3 discovery and the sub-tool integration that lets a browser workflow call back into OI's existing tool catalog (`code-execution`, `research`, `summarize`).

Sources:
- `lib/mastra/agents/browser-orchestrator.ts` — main agent
- `lib/mastra/agents/browser-extractor.ts` — sub-agent for structured extraction
- `lib/mastra/agents/browser-validator.ts` — post-run validation agent
- `lib/mastra/workflows/browser-discovery.ts` — Tier 3 workflow
- `lib/mastra/workflows/browser-replay.ts` — Tier 2 workflow (thin wrapper around the replay engine)
- `lib/browser-control/orchestration/agent.ts` — the runtime instance + tool wiring
- `lib/browser-control/orchestration/tools.ts` — Mastra tool definitions
- `lib/browser-control/orchestration/sub-tools.ts` — adapters that call OI catalog tools

---

## Why Mastra

Three reasons:

1. **Already in the project.** `@mastra/core` is registered in `lib/mastra/index.ts` with existing agents (`planner`, `researcher`, `synthesizer`). Adding browser agents extends the same registry.
2. **Agent-as-tool is native.** The orchestrator agent can expose `code-execution` (an OI catalog tool) as one of its own tools. Mastra's tool definition primitives make this clean.
3. **Step composition.** Multi-stage flows (discover → validate → sanitize → save) compose as Mastra workflow steps with clean error boundaries.

---

## Agents to add

### `browserOrchestratorAgent`

The agent that drives Stagehand for Tier 3 discovery. Goal-directed, loop-based, with a strict toolset.

```ts
// lib/mastra/agents/browser-orchestrator.ts

import { Agent } from "@mastra/core/agent";

export const browserOrchestratorAgent = new Agent({
  name: "browser-orchestrator",
  instructions: `You are an admin operator working on a real cloud browser.
You have a goal. You have a live browser, a set of tools to interact with it,
and access to helper sub-tools for math, research, and summarization.

Your job is to complete the goal. You should:

- Think before each action. Observe the page, plan the next move, then act.
- Be precise. When you fill a field, fill the right field with the right value.
- Use credential_inject for ANY login or sensitive field — never type credentials yourself, you do not have access to them.
- Use sub-tools (code_execution, research, summarize) when the task requires
  computation, lookups, or content compression. Don't reinvent — call them.
- Stop and call complete(reason) when the goal is achieved.
- Stop and call fail(reason) if the goal is impossible or you've exhausted options.
- If you encounter MFA or a CAPTCHA, call request_user_code or request_user_action.

You will be rewarded for completing the task accurately. You will be penalized
for making up actions or claiming completion when the page does not show success.`,
  model: { /* selected by ctx.selectModelForTask("browser-orchestration") at runtime */ } as never,
  tools: {
    // tools attached at instantiation time — see orchestration/tools.ts
  },
});
```

> **Implementer note:** Mastra's agent definition expects a `model` config. Do **not** hardcode a model id in the agent file — the actual model is selected via the model router at runtime. See `lib/ai/model-router.ts` and the existing pattern in `lib/mastra/agents/index.ts` for `plannerAgent` etc.
>
> The cleanest pattern: the agent is constructed once with placeholder model config, but the runtime selects the model and passes it as part of the agent invocation context. If Mastra's API requires the model at construction, switch to creating a fresh agent per run from a factory function.

### `browserExtractorAgent`

A small agent specialized for structured extraction. Used by the orchestrator's `browser_extract` tool when a Zod schema is provided. Stagehand's built-in `extract` covers most cases, but this agent handles complex multi-element extractions where Stagehand's single-pass extract is insufficient.

```ts
export const browserExtractorAgent = new Agent({
  name: "browser-extractor",
  instructions: "Extract structured data from the provided page snapshot. Strict JSON output matching the schema.",
  model: { /* small/fast model */ } as never,
  tools: {},
});
```

### `browserValidatorAgent`

The post-Tier-3 validator. See [06-tier-3-discovery.md](./06-tier-3-discovery.md) for usage.

```ts
export const browserValidatorAgent = new Agent({
  name: "browser-validator",
  instructions: "Given a user goal and the final page state, decide whether the goal was achieved. Strict JSON output.",
  model: { /* small/fast model */ } as never,
  tools: {},
});
```

---

## Workflows to add

Mastra workflows compose multiple agent calls and external steps into a single durable flow.

### `browser-discovery` workflow

```
input: { goal, userId, sessionId, initialUrl?, ctx }

steps:
  1. setup-session       (create or reuse Browserbase session)
  2. restore-cookies     (apply saved session if available)
  3. orchestrator-loop   (run browserOrchestratorAgent against Stagehand)
  4. validate-outcome    (run browserValidatorAgent)
  5. sanitize-actions    (sanitizer.ts)
  6. persist-workflow    (insert into BrowserWorkflow if validated)
  7. persist-session     (save updated cookies)
  8. teardown            (close Browserbase session)

output: { ok: true, workflowId?: string, summary, durationMs }
```

Each step has a clear failure mode:

| Step | On failure |
|---|---|
| setup-session | Throw — abort, show user-facing error |
| restore-cookies | Continue — fresh login is the fallback |
| orchestrator-loop | If `fail()` was called, mark run as failed but continue to teardown |
| validate-outcome | If invalid, mark as `validation-failed`, skip persist-workflow |
| sanitize-actions | Throw — this is a bug, abort |
| persist-workflow | Throw — DB issue, abort |
| persist-session | Continue — non-critical |
| teardown | Always runs (try/finally) |

### `browser-replay` workflow

A thin Mastra wrapper around the replay engine that adds the same lifecycle steps:

```
input: { workflow, resolvedVariables, userId, ctx }

steps:
  1. setup-session
  2. restore-cookies
  3. run-replay         (calls replay engine)
  4. on-failure: self-heal handoff (calls discovery workflow with recoveryContext)
  5. persist-session
  6. update-workflow-stats (runCount, successCount, lastUsedAt)
  7. teardown

output: { ok, workflowId, summary }
```

Step 4 is conditional and lives in the failure branch. See [13-failure-recovery.md](./13-failure-recovery.md).

---

## Tool definitions for the orchestrator

These are Mastra `Tool` definitions attached to `browserOrchestratorAgent`. The agent calls them by name with structured input.

```ts
// lib/browser-control/orchestration/tools.ts

import { z } from "zod";
import { Tool } from "@mastra/core/tools";

export const buildOrchestratorTools = (deps: {
  stagehand: Stagehand;
  recorder: Recorder;
  creds: CredentialInjector;
  ctx: ToolContext;
  guardrails: Guardrails;
}) => ({
  browser_observe: new Tool({
    id: "browser_observe",
    description: "Inspect the page and list possible next actions for a given instruction. Use this BEFORE acting when you're unsure.",
    inputSchema: z.object({ instruction: z.string() }),
    execute: async ({ context }) => {
      const result = await deps.stagehand.page.observe({ instruction: context.instruction });
      return { suggestions: result };
    },
  }),

  browser_act: new Tool({
    id: "browser_act",
    description: "Execute one natural-language action on the browser (click, fill, select, scroll). NEVER pass credentials — use credential_inject.",
    inputSchema: z.object({ instruction: z.string(), reasoning: z.string() }),
    execute: async ({ context }) => {
      deps.guardrails.assertCanAct();
      const action = await deps.stagehand.page.act({ action: context.instruction });
      deps.recorder.record({ kind: "act", instruction: context.instruction, action, timestamp: Date.now() });
      return { ok: true, action };
    },
  }),

  browser_extract: new Tool({
    id: "browser_extract",
    description: "Extract structured data from the current page. Bind the output to a name for later reference.",
    inputSchema: z.object({
      instruction: z.string(),
      bindingName: z.string(),
      schema: z.unknown().optional(),
    }),
    execute: async ({ context }) => {
      const result = await deps.stagehand.page.extract({
        instruction: context.instruction,
        schema: context.schema as never,
      });
      deps.recorder.record({
        kind: "extract",
        instruction: context.instruction,
        schema: context.schema,
        result,
        bindingName: context.bindingName,
        timestamp: Date.now(),
      });
      return { binding: context.bindingName, result };
    },
  }),

  browser_navigate: new Tool({
    id: "browser_navigate",
    description: "Navigate to a URL.",
    inputSchema: z.object({ url: z.string().url() }),
    execute: async ({ context }) => {
      await deps.stagehand.page.goto(context.url, { waitUntil: "domcontentloaded" });
      deps.recorder.record({ kind: "navigate", url: context.url, timestamp: Date.now() });
      return { ok: true };
    },
  }),

  credential_inject: new Tool({
    id: "credential_inject",
    description:
      "Fill a credential field. You CANNOT specify the value — the system fills it from the encrypted vault. Specify the field type and the platform.",
    inputSchema: z.object({
      field: z.enum(["username", "password", "totp", "custom"]),
      customKey: z.string().optional(),
      selector: z.string().describe("CSS selector for the input field on the current page"),
      platform: z.string().describe("Platform domain, e.g. 'trapmls.com'"),
    }),
    execute: async ({ context }) => {
      // Critical: we do NOT pass any credential value through the agent's
      // tool result. The injector returns only ok/failure.
      await deps.creds.fillByField({
        field: context.field,
        customKey: context.customKey,
        selector: context.selector,
        platform: context.platform,
        page: deps.stagehand.page,
      });
      deps.recorder.record({
        kind: "credential_fill",
        field: context.field,
        customKey: context.customKey,
        selector: context.selector,
        platform: context.platform,
        timestamp: Date.now(),
      });
      return { ok: true };
    },
  }),

  request_user_code: new Tool({
    id: "request_user_code",
    description: "Pause and ask the user for a one-time code (MFA/2FA). The code is filled into the page automatically — you never see it.",
    inputSchema: z.object({
      reason: z.string(),
      selector: z.string(),
      platform: z.string(),
    }),
    execute: async ({ context }) => {
      const code = await deps.ctx.emit({ kind: "user-input-required" as never, ... } as never); // see 10-ui-transparency.md
      // The injector handles writing — this scope still does not see the value.
      await deps.creds.fillOneTimeCode({ code, selector: context.selector, page: deps.stagehand.page });
      deps.recorder.record({ kind: "credential_fill", field: "totp", selector: context.selector, platform: context.platform, timestamp: Date.now() });
      return { ok: true };
    },
  }),

  request_user_action: new Tool({
    id: "request_user_action",
    description: "Pause and let the user interact with the live browser directly (e.g., to solve a CAPTCHA). Returns when the user signals continue.",
    inputSchema: z.object({ reason: z.string() }),
    execute: async ({ context }) => {
      await deps.ctx.emit({ kind: "user-action-required", reason: context.reason } as never);
      // Wait for user-continue signal from the chat UI.
      await waitForContinueSignal(deps.ctx);
      return { ok: true };
    },
  }),

  // Sub-tool wrappers — these call OI catalog tools.
  code_execution: buildSubToolWrapper("code-execution", deps),
  research: buildSubToolWrapper("research", deps),
  summarize: buildSubToolWrapper("summarize", deps),

  complete: new Tool({
    id: "complete",
    description: "Declare the goal achieved. Provide a one-sentence summary.",
    inputSchema: z.object({ summary: z.string() }),
    execute: async ({ context }) => {
      deps.guardrails.signalComplete();
      return { ok: true, summary: context.summary };
    },
  }),

  fail: new Tool({
    id: "fail",
    description: "Declare the goal cannot be achieved. Provide the reason.",
    inputSchema: z.object({ reason: z.string() }),
    execute: async ({ context }) => {
      deps.guardrails.signalFail(context.reason);
      return { ok: false, reason: context.reason };
    },
  }),
});
```

---

## Sub-tool calls — calling OI catalog tools from within the orchestrator

This is how the agent does math, research, or summarization mid-workflow. The orchestrator's `code_execution` tool is a Mastra wrapper that calls into the existing OI catalog tool's `execute` function.

```ts
// lib/browser-control/orchestration/sub-tools.ts

import type { ToolContext } from "@/lib/tools/types";
import { getRegisteredToolById } from "@/lib/tools/registry";

export function buildSubToolWrapper(toolId: string, deps: { ctx: ToolContext; recorder: Recorder; guardrails: Guardrails }) {
  return new Tool({
    id: toolId.replace(/-/g, "_"),
    description: `Call the OI ${toolId} tool with structured input.`,
    inputSchema: z.object({
      input: z.record(z.string(), z.unknown()),
      bindingName: z.string().optional(),
    }),
    execute: async ({ context }) => {
      deps.guardrails.assertCanCallSubTool(toolId);

      const tool = getRegisteredToolById(toolId);
      if (!tool) throw new Error(`Sub-tool not found: ${toolId}`);

      // Validate the input against the sub-tool's schema.
      const parsedInput = tool.inputSchema.parse(context.input);

      // Execute. The sub-tool emits its own progress events via deps.ctx —
      // they appear in the chat UI as nested progress under the parent tool.
      const result = await tool.execute(parsedInput, deps.ctx);

      deps.recorder.record({
        kind: "tool_call",
        toolId,
        input: parsedInput,
        output: result,
        bindingName: context.bindingName,
        timestamp: Date.now(),
      });

      return { result };
    },
  });
}
```

> **Implementer note:** `getRegisteredToolById` is a function we add to `lib/tools/registry.ts`. The current registry exposes `tools[]` and `buildRegistryTools()` — we add a `getRegisteredToolById(id)` helper alongside.

### Why sub-tools reuse the existing catalog

Three reasons:

1. **No duplicate maintenance.** `code-execution`'s sandbox, package whitelist, and quotas are non-trivial. We don't reimplement.
2. **Cost accounting and quota enforcement happen in one place.** The catalog tools have rate limits and accounting hooks — sub-tool calls inherit those.
3. **The chat UI already renders catalog tool progress.** When `code-execution` runs as a sub-tool, the user sees its execution panel inline within the browser-automation flow, with no extra UI work.

---

## Recording sub-tool calls into the workflow

When the orchestrator calls `code_execution` mid-flow, the recorder captures:

```ts
{
  kind: "tool_call",
  toolId: "code-execution",
  input: { task: "compute 5% of {{listing_price}}" },
  output: { result: 42500 },
  bindingName: "commission",
}
```

The sanitizer converts this to a `WorkflowStep`:

```ts
{
  type: "tool_call",
  toolId: "code-execution",
  toolInput: { task: "compute 5% of {{listing_price}}" },
  outputBinding: "commission",
  description: "Calculate 5% commission",
  // no selector, value, etc.
}
```

On replay, the step calls the same OI catalog tool with the (re-interpolated) input. The result binds to `commission`, which can be referenced in later steps via `{{commission}}`.

---

## Concurrency & shared resources

Each Tier 3 run has its own `stagehand`, `recorder`, `creds`, `guardrails` — there is no cross-run state in any agent or tool. The agents themselves are stateless; the toolset is constructed per-run via `buildOrchestratorTools(deps)`.

The Mastra registry (`lib/mastra/index.ts`) holds singletons of agent definitions but those are read-only. Two simultaneous runs do not interfere.

---

## Registering with `lib/mastra/index.ts`

```ts
import { Mastra } from "@mastra/core";
import { plannerAgent, researcherAgent, synthesizerAgent } from "./agents";
import {
  browserOrchestratorAgent,
  browserExtractorAgent,
  browserValidatorAgent,
} from "./agents/browser";
import { researchWorkflow } from "./workflows/research";
import { browserDiscoveryWorkflow } from "./workflows/browser-discovery";
import { browserReplayWorkflow } from "./workflows/browser-replay";

export const mastra = new Mastra({
  agents: {
    planner: plannerAgent,
    researcher: researcherAgent,
    synthesizer: synthesizerAgent,
    "browser-orchestrator": browserOrchestratorAgent,
    "browser-extractor": browserExtractorAgent,
    "browser-validator": browserValidatorAgent,
  },
  workflows: {
    research: researchWorkflow,
    "browser-discovery": browserDiscoveryWorkflow,
    "browser-replay": browserReplayWorkflow,
  },
});
```

---

## What NOT to do

- **Do NOT** make the orchestrator agent call Stagehand directly bypassing the tool layer. Every browser interaction must go through a registered tool so the recorder captures it.
- **Do NOT** import `@/lib/tools/definitions/code-execution` directly from the orchestration code. Use `getRegisteredToolById` to keep the integration generic.
- **Do NOT** add a `browser_screenshot` tool. The live view iframe is the user's window — separate screenshots add noise. (We may add this later for debugging, but it's not v1.)
- **Do NOT** let the orchestrator call `browser_act` with a credential value in the instruction (e.g., `act("fill the password field with hunter2")`). The instructions sent to Stagehand are visible to the LLM. Credentials only go through `credential_inject`.
