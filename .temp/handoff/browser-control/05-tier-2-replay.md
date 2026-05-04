# 05 — Tier 2: Cached Workflow Replay

The replay engine executes a `BrowserWorkflow` against a Browserbase session using raw Playwright. No AI calls happen during replay — that's the whole point of caching. AI re-enters only when self-healing kicks in (see [13-failure-recovery.md](./13-failure-recovery.md)).

Source: `lib/browser-control/replay/engine.ts`.

---

## Replay engine contract

```ts
// lib/browser-control/replay/engine.ts

export type ReplayInput = {
  workflow: BrowserWorkflow;
  resolvedVariables: ResolvedVariables;
  page: Page;                       // attached to a Browserbase session
  creds: CredentialInjector;
  ctx: ToolContext;
};

export type ReplayResult =
  | { ok: true; bindings: Record<string, unknown>; summary?: string }
  | {
      ok: false;
      failedStepIndex: number;
      failedStep: WorkflowStep;
      error: Error;
      bindings: Record<string, unknown>; // partial bindings up to failure
    };

export async function replay(input: ReplayInput): Promise<ReplayResult>;
```

`bindings` accumulates outputs from `extract` and `tool_call` steps. A failure does not throw — it returns `{ ok: false, ... }` so the caller can choose whether to self-heal.

---

## Step-by-step execution flow

For each step in `workflow.steps`:

1. **Emit progress**: `ctx.step({ id: step.id, title: step.description }, async () => {...})`.
2. **Resolve variable references** in `step.value`, `step.url`, `step.toolInput`, etc. using `resolvedVariables` and `bindings`.
3. **Execute the step** based on its type (see step-type table below).
4. **Apply post-step wait** if `step.waitMs` or `step.waitForSelector` is set.
5. **Catch errors and retry** up to `step.retries` times before bailing.
6. **On bail**, return `{ ok: false, failedStepIndex, ... }`.

---

## Step type executors

Each step type maps to a Playwright operation. Keep this dispatch in `lib/browser-control/replay/engine.ts` as a single switch — do not split across files.

| Step type | Playwright operation |
|---|---|
| `navigate` | `page.goto(url, { waitUntil: 'domcontentloaded' })` |
| `click` | `resolveSelector(...).click()` |
| `fill` | `resolveSelector(...).fill(interpolatedValue)` |
| `credential_fill` | hand off to `creds` injector — never goes through replay's variable interpolation |
| `select` | `resolveSelector(...).selectOption(value)` |
| `upload` | `resolveSelector(...).setInputFiles(filePaths)` |
| `wait` | `page.waitForSelector(...)` or `page.waitForTimeout(waitMs)` |
| `extract` | `page.locator(selector).textContent()` (simple) or use Stagehand's `page.extract(schema)` (structured) |
| `tool_call` | invoke OI catalog tool via `lib/browser-control/orchestration/sub-tools.ts` |
| `assert` | check condition, throw on false |

### `credential_fill` — special path

```ts
case "credential_fill": {
  if (!step.selector) throw new Error("credential_fill requires selector");
  const platform = workflow.targetDomain;
  if (step.credentialField === "username") {
    await creds.fillUsername({ selector: step.selector.primary, fallbacks: step.selector.fallbacks, platform, page });
  } else if (step.credentialField === "password") {
    await creds.fillPassword({ selector: step.selector.primary, fallbacks: step.selector.fallbacks, platform, page });
  } else if (step.credentialField === "totp") {
    await creds.fillTotp({ selector: step.selector.primary, platform, page });
  } else if (step.credentialField === "custom" && step.customCredentialKey) {
    await creds.fillCustom({ key: step.customCredentialKey, selector: step.selector.primary, platform, page });
  }
  break;
}
```

The credential injector handles selector fallbacks itself and never returns the value to this scope. See [08-credentials-and-sessions.md](./08-credentials-and-sessions.md).

### `extract` — binding outputs

```ts
case "extract": {
  if (!step.outputBinding) throw new Error("extract requires outputBinding");
  // Use Stagehand's structured extract if extractSchema is defined, else
  // a simple textContent call.
  const value = step.extractSchema
    ? await stagehand.page.extract({ instruction: step.description, schema: step.extractSchema })
    : await page.locator(step.selector!.primary).textContent();
  bindings[step.outputBinding] = value;
  break;
}
```

> **Implementer note:** Tier 2 replay can use Stagehand's `extract` API (structured data) without calling the LLM-driven `act` API. Stagehand's `extract` does invoke an LLM internally, but it is bounded and acceptable. If extraction is on the hot path of cost, swap to a deterministic `page.evaluate(...)` selector — but that requires the recorder to capture exact CSS paths. Default to Stagehand `extract`.

### `tool_call` — sub-tool invocation

```ts
case "tool_call": {
  if (!step.toolId) throw new Error("tool_call requires toolId");
  const interpolatedInput = interpolateVariables(step.toolInput ?? {}, resolvedVariables, bindings);
  const result = await callSubTool({ toolId: step.toolId, input: interpolatedInput, ctx });
  if (step.outputBinding) bindings[step.outputBinding] = result.data;
  break;
}
```

Sub-tools are tracked in [07-mastra-orchestration.md](./07-mastra-orchestration.md).

---

## Variable interpolation

`step.value`, `step.url`, and any string field in `step.toolInput` may contain `{{varName}}` placeholders. The interpolator resolves them in this order:

1. `bindings` (outputs from earlier steps in this run)
2. `resolvedVariables` (from the variable resolver — user input, files, vault for non-credential cases)

```ts
// lib/browser-control/replay/interpolate.ts

export function interpolateString(
  template: string,
  vars: ResolvedVariables,
  bindings: Record<string, unknown>
): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    if (key in bindings) return String(bindings[key]);
    if (key in vars) return String(vars[key]);
    throw new Error(`Unresolved variable: ${key}`);
  });
}
```

Credential-typed variables are NEVER interpolated through this function. They take the `credential_fill` step path described above.

---

## Selector resolution with fallbacks

When a step's primary selector fails (zero matches or timeout), the engine tries fallbacks before declaring failure.

```ts
// lib/browser-control/replay/selectors.ts

export async function resolveSelector(
  page: Page,
  selector: { primary: string; fallbacks: string[] }
): Promise<Locator> {
  const candidates = [selector.primary, ...selector.fallbacks];
  for (const sel of candidates) {
    const locator = page.locator(sel);
    try {
      await locator.waitFor({ state: "attached", timeout: 2000 });
      return locator;
    } catch {
      continue;
    }
  }
  throw new SelectorNotFoundError(selector.primary, selector.fallbacks);
}
```

`SelectorNotFoundError` is the trigger for self-healing — see "Failure detection" below.

---

## Failure detection and self-healing trigger

Any thrown error during step execution counts as a step failure. The engine retries `step.retries` times, then surfaces the failure:

```ts
const HEAL_TRIGGERING_ERRORS = [
  SelectorNotFoundError,
  TimeoutError, // from Playwright
  AssertionFailedError,
];

function shouldSelfHeal(err: unknown): boolean {
  return HEAL_TRIGGERING_ERRORS.some((Cls) => err instanceof Cls);
}
```

Errors that should NOT trigger self-healing:
- Network errors (transient — retry the step instead, then bail).
- Browserbase session-level errors (the session is dead — abort, don't try to heal).
- Validation errors from `tool_call` outputs (the workflow contract is wrong — abort).

When a heal-triggering error escapes retries, the replay returns `{ ok: false, failedStepIndex, ... }`. The orchestrator (top-level `runWebAutomation`) decides whether to invoke the self-healing flow. See [13-failure-recovery.md](./13-failure-recovery.md).

---

## Browser state preservation across self-heal

The replay engine **does not close the browser** when it returns `{ ok: false }`. The Browserbase session is owned by the top-level orchestrator and outlives a single replay attempt. This is what makes resume-from-failure work: when self-healing takes over, the browser is exactly where the failed step left it.

Cookies, localStorage, current URL, in-progress form values, opened modals — all preserved.

---

## Successful completion

On full success, the engine:

1. Updates `bindings` with all extracted outputs.
2. Returns `{ ok: true, bindings, summary }`.
3. Increments `runCount` and `successCount` on the workflow row (the orchestrator does this — not the engine).
4. Updates `lastUsedAt` to now (the orchestrator does this).
5. Emits `ctx.emit({ kind: "completed", summary })`.

---

## Replay-time guardrails

- **Per-step timeout**: default 30 seconds. Configurable via env var `BROWSER_CONTROL_STEP_TIMEOUT_MS`. Step types that legitimately take longer (uploads, large form submissions) override this via `step.options.timeoutMs`.
- **Total replay timeout**: default 8 minutes. Same env var as Tier 3 max session duration. If exceeded, replay returns `{ ok: false }` with a synthetic timeout error — DOES NOT trigger self-heal.
- **Max steps per workflow**: 200. Workflows recorded with more steps are rejected at save time — the recorder must split.

See [12-config-and-guardrails.md](./12-config-and-guardrails.md).

---

## What replay does NOT do

The replay engine is intentionally narrow. It does NOT:

- Discover new selectors when none match (that's self-heal's job).
- Re-prompt the user for variables (resolution is upstream).
- Decide whether to save a successful run as a new version (that's the orchestrator's job, post-run).
- Create or close Browserbase sessions (that's `lib/browser-control/browser/browserbase-client.ts`).
- Persist credentials or sessions (that's the credentials and sessions modules).

Keep the engine focused on "execute steps against a live page." Anything else belongs elsewhere.

---

## Testing

Unit-level test fixtures live under `tests/browser-control/replay/`. Pattern:

1. Stand up a local Playwright page pointing at a fixture HTML file.
2. Construct a synthetic `BrowserWorkflow` (no DB).
3. Call `replay(...)`.
4. Assert page state and `bindings`.

For end-to-end replay tests against real Browserbase, use a dedicated test project in Browserbase and tag tests with `@e2e`. These run nightly, not on every PR.
