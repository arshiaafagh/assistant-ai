# 06 — Tier 3: AI Discovery

Tier 3 uses Stagehand to drive a live Browserbase session with an LLM. The orchestrator agent (Mastra) decides what action to take next, Stagehand executes it, and the recorder captures every action for future replay. After the goal is achieved, the validator confirms success and the sanitizer converts captured actions into a parameterized `BrowserWorkflow`.

Sources:
- `lib/browser-control/discovery/stagehand-runner.ts`
- `lib/browser-control/discovery/recorder.ts`
- `lib/browser-control/discovery/sanitizer.ts`
- `lib/browser-control/discovery/validator.ts`
- `lib/browser-control/orchestration/agent.ts` (the Mastra agent — see [07-mastra-orchestration.md](./07-mastra-orchestration.md))

---

## High-level flow

```
1. Setup: create Browserbase session, attach Stagehand.
2. Run: orchestrator agent (Mastra) drives Stagehand toward the goal.
   - Each action is captured by the recorder.
   - Sub-tools (code-execution, research, summarize) are also recorded.
   - Credential fills bypass AI entirely (see 08).
3. Validate: a separate validator agent inspects the final page state and
   confirms the goal was achieved.
4. Sanitize: recorded actions → workflow steps. Specific values become
   {{variables}}. Variable manifest is inferred.
5. Save: workflow saved with trustLevel="unverified".
6. Teardown: session closed; cookies persisted (see 08).
```

---

## Stagehand setup

```ts
// lib/browser-control/discovery/stagehand-runner.ts

import { Stagehand } from "@browserbasehq/stagehand";
import { config } from "@/lib/browser-control/config";

export async function createStagehandSession(args: {
  userId: string;
  initialUrl?: string;
  reusedSessionCookies?: SessionCookies;
}) {
  const stagehand = new Stagehand({
    env: "BROWSERBASE",
    apiKey: config.browserbaseApiKey,
    projectId: config.browserbaseProjectId,
    modelName: config.tier3ModelName,    // configurable, default "claude-sonnet-4-6"
    modelClientOptions: {
      apiKey: config.anthropicApiKey,    // Stagehand's own LLM call path
    },
    // verbose: 1, // enable in dev
    // logger: customLogger,             // wire to ctx.emit thinking events
  });

  await stagehand.init();

  // Restore session cookies if available (see 08-credentials-and-sessions.md).
  if (args.reusedSessionCookies) {
    await stagehand.context.addCookies(args.reusedSessionCookies.cookies);
  }

  if (args.initialUrl) {
    await stagehand.page.goto(args.initialUrl);
  }

  return {
    stagehand,
    page: stagehand.page,            // a Playwright Page (extended by Stagehand)
    context: stagehand.context,
    sessionId: stagehand.browserbaseSessionID,
    liveViewUrl: await getLiveViewUrl(stagehand.browserbaseSessionID!),
  };
}
```

`getLiveViewUrl` calls Browserbase's debug API to retrieve the iframe-embeddable URL. See [10-ui-transparency.md](./10-ui-transparency.md).

---

## The orchestrator agent

The agent that drives Stagehand is implemented in Mastra. It exposes a small toolset:

- `browser_observe(instruction)` — returns candidate actions without executing
- `browser_act(instruction)` — executes a natural-language action
- `browser_extract(instruction, schema)` — extracts structured data
- `browser_navigate(url)` — direct navigation
- `credential_inject(field, platform)` — fill a credential field. **Receives no value back, ever.**
- `code_execution(input)` — sub-tool: math, scripting
- `research(input)` — sub-tool: web research
- `summarize(input)` — sub-tool: condense text
- `complete(reason, finalNotes)` — declares the goal achieved
- `fail(reason)` — declares the goal cannot be achieved

The agent runs in a loop until `complete` or `fail` is called, or guardrails (max steps / max time) trigger.

Full agent spec → [07-mastra-orchestration.md](./07-mastra-orchestration.md).

---

## The recorder

The recorder wraps every agent tool call and captures the resulting browser action(s). It produces an ordered list of `RecordedAction` events that will later be sanitized into `WorkflowStep` rows.

```ts
// lib/browser-control/discovery/recorder.ts

export type RecordedAction =
  | {
      kind: "navigate";
      url: string;
      timestamp: number;
    }
  | {
      kind: "act";              // captured from Stagehand page.act
      instruction: string;
      action: StagehandAction;  // includes selector, action type, value
      timestamp: number;
    }
  | {
      kind: "credential_fill";
      field: "username" | "password" | "totp" | "custom";
      customKey?: string;
      selector: string;
      platform: string;
      timestamp: number;
    }
  | {
      kind: "extract";
      instruction: string;
      schema: unknown;
      result: unknown;          // the extracted data — sanitized later
      bindingName: string;
      timestamp: number;
    }
  | {
      kind: "tool_call";
      toolId: string;
      input: unknown;
      output: unknown;
      bindingName?: string;
      timestamp: number;
    };

export class Recorder {
  private actions: RecordedAction[] = [];

  record(action: RecordedAction) {
    this.actions.push(action);
  }

  getActions() {
    return [...this.actions];
  }

  reset() {
    this.actions = [];
  }
}
```

The recorder is a plain object that the agent's tool implementations write to as a side-effect. There is no async coupling — recording is synchronous and lossless.

### What Stagehand returns from `act()`

Stagehand's `page.act(instruction)` returns metadata describing the action it performed:

```ts
type StagehandAction = {
  action: "click" | "fill" | "select" | "press" | "hover" | "scroll" | "navigate";
  selector: string;        // the resolved selector Stagehand used
  selectorMethod: "xpath" | "css" | "playwright" | "ai-derived";
  value?: string;          // for fill / select
  elementText?: string;    // human-readable snippet of the target element
};
```

The recorder captures this verbatim. The sanitizer (next section) converts it into a `WorkflowStep`.

---

## The sanitizer

The sanitizer transforms `RecordedAction[]` into `(WorkflowStep[], VariableDef[])`. It runs after the orchestrator completes successfully.

### Three responsibilities

1. **Strip specific values, replace with variables.** When a `fill` action contains a value like `"123 Main St"`, the sanitizer replaces it with `{{address}}` and adds `{ name: "address", type: "text", description: "Property address" }` to the variable manifest.
2. **Build selector fallbacks.** For each action, generate up to 2 fallback selectors using alternative strategies (aria-label, role+name, text content). This makes Tier 2 replay robust to minor markup changes.
3. **Coalesce trivial actions.** Collapse adjacent waits, drop redundant focus events.

### How variable extraction is decided

The sanitizer asks: "is this value the same every run, or specific to this request?" The answer determines whether to keep it inline or convert to a variable.

```ts
// lib/browser-control/discovery/sanitizer.ts

const sanitizeTask = {
  taskType: "browser-workflow-sanitization",
  goal: "convert recorded actions into a reusable workflow",
  preferredQualities: ["general reasoning", "synthesis", "classification"],
};

const sanitizeResult = await ctx.generateTextWithModelRouter({
  task: sanitizeTask,
  prompt: `You are sanitizing recorded browser actions into a reusable workflow template.

User's original goal: "${userGoal}"

Recorded fill actions:
${fillActions
  .map((a, i) => `[${i}] selector="${a.selector}" value="${a.value}" element="${a.elementText}"`)
  .join("\n")}

For each fill action, decide:
- If the value is structural (e.g., a checkbox state, a fixed dropdown choice that's the same every run): keep the value inline.
- If the value is request-specific (e.g., an address, a price, a person's name): replace with a variable. Pick a short snake_case variable name and a one-sentence description.

Return strict JSON:
[
  { "index": 0, "isVariable": true|false, "variableName"?: "address", "variableType"?: "text"|"number"|"date"|"file", "variableDescription"?: "..." }
]`,
  temperature: 0,
});
```

Credentials are NEVER routed through this prompt. Any `credential_fill` action skips the sanitizer's variable inference entirely — it is already structurally typed as a credential.

### Generating selector fallbacks

For each `act` action that resolved to a CSS or XPath selector, the sanitizer generates fallbacks via Stagehand's `observe()` against the same page state, asking for alternative locators:

```ts
const observation = await stagehand.page.observe({
  instruction: `Identify alternative locators for: ${actionInstruction}`,
  returnAction: false,
});
// observation contains additional selector candidates
```

In practice, the sanitizer cannot re-run `observe` on a frozen page state, so v1 takes a simpler approach: generate fallbacks from the captured `elementText` and inferred ARIA attributes:

```ts
function generateFallbacks(action: StagehandAction): string[] {
  const fallbacks: string[] = [];
  if (action.elementText) {
    fallbacks.push(`text="${action.elementText.trim().slice(0, 50)}"`);
  }
  // If selector contains an aria-label, generate a role-based fallback.
  const ariaMatch = action.selector.match(/aria-label="([^"]+)"/);
  if (ariaMatch) {
    fallbacks.push(`[role="button"][aria-label="${ariaMatch[1]}"]`);
  }
  return fallbacks;
}
```

The selector resolver (replay engine) tries these in order. See [05-tier-2-replay.md](./05-tier-2-replay.md).

### Output of the sanitizer

```ts
type SanitizeResult = {
  steps: WorkflowStep[];
  variables: VariableDef[];
};

export function sanitize(args: {
  userGoal: string;
  actions: RecordedAction[];
  ctx: ToolContext;
}): Promise<SanitizeResult>;
```

---

## The validator

After the orchestrator declares `complete`, the validator inspects the final page state to confirm the goal was achieved. This is the "AI self-validation" referenced in the trust system.

```ts
// lib/browser-control/discovery/validator.ts

export async function validate(args: {
  userGoal: string;
  finalUrl: string;
  pageSnapshot: string;     // small DOM snapshot — see below
  recordedSummary: string;  // one-line summary the agent produced via complete(reason)
  ctx: ToolContext;
}): Promise<{ valid: boolean; confidence: number; reason: string }>;
```

### Snapshot strategy

A full DOM is too large to feed to the LLM. The snapshot is an extracted representation of the page's "outcome region":

```ts
const snapshot = await stagehand.page.extract({
  instruction:
    "Summarize the current page state in 5 lines or fewer. Include any visible success messages, IDs, confirmation numbers, or error messages.",
  schema: z.object({
    pageTitle: z.string(),
    visibleHeading: z.string().nullable(),
    successIndicators: z.array(z.string()),
    errorIndicators: z.array(z.string()),
    keyValues: z.record(z.string(), z.string()),
  }),
});
```

The validator prompt:

```
User asked: "${userGoal}"

Agent reports completion. Final state:
- URL: ${finalUrl}
- Title: ${snapshot.pageTitle}
- Heading: ${snapshot.visibleHeading}
- Success indicators: ${snapshot.successIndicators.join(", ")}
- Error indicators: ${snapshot.errorIndicators.join(", ")}
- Key values: ${JSON.stringify(snapshot.keyValues)}

Did the agent achieve the user's goal? Return strict JSON:
{ "valid": true|false, "confidence": 0.0..1.0, "reason": "..." }
```

If `valid: true && confidence >= 0.8`, save the workflow as `unverified`. If `valid: false`, do NOT save the workflow — log the failure for analytics. The user is told the task completed (since the agent reached `complete`), but the trust system protects future users from a bad workflow being replayed.

> **Why 0.8 and not 0.85 like the matcher?** Validation is a simpler task than matching, and the validator has direct access to the final state. A slightly lower bar is fine here. Configurable via env var.

---

## Save flow

```ts
// pseudo-code in lib/browser-control/discovery/index.ts

const sanitized = await sanitize({ userGoal, actions: recorder.getActions(), ctx });
const validation = await validate({ ... });

if (!validation.valid) {
  await persistRun({ ...run, outcome: "validation-failed" });
  return { ok: true, savedWorkflow: null }; // user's task done, but no workflow saved
}

const saved = await db.insert(browserWorkflow).values({
  name: deriveNameFromGoal(userGoal),
  intentDescription: deriveIntentDescription(userGoal, sanitized.steps),
  targetDomain: extractDomainFromActions(sanitized.steps),
  additionalDomains: collectAdditionalDomains(sanitized.steps),
  steps: sanitized.steps,
  variables: sanitized.variables,
  source: "ai-discovered",
  trustLevel: "unverified",
  scope: "global",
  versionNumber: 1,
  createdByUserId: userId,
}).returning();
```

The orchestrator emits a final progress event so the chat UI shows the `◎ Workflow saved for next time.` notification (see [10-ui-transparency.md](./10-ui-transparency.md)).

---

## Special discovery cases

### MFA / 2FA encountered

If the orchestrator agent observes an MFA prompt (text contains "verification code", "2FA", "authenticator"), it calls a special `request_user_code(reason)` tool. This tool:

1. Pauses the agent loop.
2. Emits a `user-input-required` progress event with `field: "mfa-code"`.
3. The chat UI prompts the user.
4. Once the user submits, the value flows back through `credential_inject` (NOT through any AI prompt).

The MFA fill is recorded as a `credential_fill` step with `customCredentialKey: "totp"`. On replay, the system pauses and prompts the user the same way — there is no way to automate one-time codes without storing them, which we do not do.

### CAPTCHA encountered

Browserbase's anti-bot residential routing solves most CAPTCHAs implicitly. For ones that still surface:

1. The orchestrator detects the CAPTCHA via observation.
2. It calls a `request_user_action("solve CAPTCHA")` tool.
3. The user sees the live browser and can solve it directly in the iframe (Browserbase's live view supports user input).
4. After solving, the agent resumes.

CAPTCHAs are NOT recorded as workflow steps (they're transient and unreplay-able).

### Goal cannot be completed

If the agent calls `fail(reason)`, the run is marked as `outcome: "failed"`, no workflow is saved, and the chat surfaces the reason to the user. This is distinct from a crash — `fail()` means the agent reasoned about the page and decided the goal is impossible (e.g., "the requested item is out of stock and cannot be ordered").

---

## Costs and guardrails

Tier 3 is the most expensive tier. Hard limits, all configurable:

- `BROWSER_CONTROL_TIER3_MAX_DURATION_MS` — default 8 minutes.
- `BROWSER_CONTROL_TIER3_MAX_STEPS` — default 80 actions.
- `BROWSER_CONTROL_TIER3_MAX_DAILY_PER_USER` — default 20 runs/day.
- `BROWSER_CONTROL_TIER3_MAX_CONCURRENT_PER_USER` — default 1 run.

When a limit is reached, the orchestrator emits `fail("limit reached: ...")` and exits cleanly. See [12-config-and-guardrails.md](./12-config-and-guardrails.md) for the full list and how to change them.
