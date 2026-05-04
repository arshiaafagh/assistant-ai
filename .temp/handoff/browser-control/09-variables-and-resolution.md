# 09 — Variables and Resolution

A workflow has a variable manifest declaring what it needs at runtime. The resolver fills those values from three sources before execution starts. This document describes variable types, the resolution order, and the runtime binding system.

Sources:
- `lib/browser-control/types.ts` — `VariableDef`
- `lib/browser-control/variables/extractor.ts` — AI extraction agent
- `lib/browser-control/variables/resolver.ts` — orchestrates resolution
- `lib/browser-control/variables/bindings.ts` — runtime step output bindings

---

## Variable types

```ts
type VariableType =
  | "text"        // free text — strings, names, addresses, descriptions
  | "number"      // integer or float
  | "date"        // ISO 8601 date string
  | "file"        // a single file from the chat's recent uploads
  | "fileArray"   // multiple files
  | "credential"; // resolved from the encrypted vault — never goes through AI extraction
```

### `credential` is special

The `credential` type bypasses the entire resolution flow. Credential variables in the manifest exist only to declare a dependency: "this workflow needs login credentials for `targetDomain`." The actual injection happens through the `credential_fill` step type via the `CredentialInjector` (see [08-credentials-and-sessions.md](./08-credentials-and-sessions.md)).

The resolver treats credential variables as a **pre-flight check**: it verifies that the user has stored credentials for the platform, and if not, triggers the credential prompt before the workflow starts. The actual credential value is never returned by the resolver.

---

## Resolution order

For each non-credential variable in the manifest:

```
1. Check chat-recent files (for type=file or fileArray).
2. Run extraction agent on user's goal text.
3. If still unresolved and required, ask the user.
```

For credential variables:

```
1. Check vault for (userId, workflow.targetDomain).
2. If missing and required, trigger first-run credential prompt.
```

---

## File matching

Files come from `ctx.recentFiles` (existing field on `ToolContext` in `lib/tools/types.ts`). The resolver matches files to file-typed variables:

```ts
// lib/browser-control/variables/resolver.ts (file matching)

function matchFiles(variable: VariableDef, available: ToolInputFile[]): ToolInputFile[] {
  // Heuristic match by name pattern + variable description.
  // For simple cases (one file, one variable), it's direct.
  // For multiple, ask the LLM to pair them based on description.
  if (available.length === 0) return [];
  if (variable.type === "file") return available.slice(0, 1);
  if (variable.type === "fileArray") return available;
  return [];
}
```

For workflows with multiple file-typed variables (rare), the resolver runs a small classification call to pair files to variable descriptions:

```ts
// only when more than one file-typed variable exists
const pairing = await ctx.generateTextWithModelRouter({
  task: { taskType: "file-variable-pairing", goal: "match files to variables" },
  prompt: `Variables expecting files:
${fileVars.map((v, i) => `[${i}] ${v.name}: ${v.description}`).join("\n")}

Available files:
${available.map((f, i) => `[${i}] ${f.name} (${f.mediaType})`).join("\n")}

Return JSON: [{"variableIndex": 0, "fileIndices": [1, 2]}]`,
  temperature: 0,
});
```

---

## AI extraction for text/number/date variables

The extractor agent takes the user's goal and the variable manifest, and returns a `{ name → value }` mapping. **All non-credential, non-file variables are extracted in a single call.**

```ts
// lib/browser-control/variables/extractor.ts

export async function extractVariables(args: {
  userGoal: string;
  variables: VariableDef[];
  ctx: ToolContext;
}): Promise<{
  resolved: Record<string, unknown>;
  missing: string[];
}> {
  const { userGoal, variables, ctx } = args;
  const targetVars = variables.filter(
    (v) => v.type !== "credential" && v.type !== "file" && v.type !== "fileArray"
  );

  if (targetVars.length === 0) {
    return { resolved: {}, missing: [] };
  }

  const result = await ctx.generateTextWithModelRouter({
    task: {
      taskType: "browser-variable-extraction",
      goal: userGoal,
      preferredQualities: ["routing", "classification", "general reasoning"],
      constraints: ["return strict JSON", "no preamble", "use null for missing"],
    },
    prompt: `User goal: "${userGoal}"

Extract the following variables from the goal. Use null for any variable that cannot be confidently extracted.

Variables:
${targetVars
  .map((v) => `- ${v.name} (${v.type}): ${v.description}${v.required ? " [required]" : ""}`)
  .join("\n")}

Return JSON: { "varName": value | null, ... }
For dates, use ISO 8601 (YYYY-MM-DD).
For numbers, use bare numbers (no commas, no currency symbols).
For text, use the most direct extraction without paraphrasing.`,
    temperature: 0,
  });

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(result.text);
  } catch {
    parsed = {};
  }

  const resolved: Record<string, unknown> = {};
  const missing: string[] = [];

  for (const v of targetVars) {
    const val = parsed[v.name];
    if (val === null || val === undefined) {
      if (v.required) missing.push(v.name);
    } else {
      resolved[v.name] = coerceType(val, v.type);
    }
  }

  return { resolved, missing };
}

function coerceType(value: unknown, type: VariableType): unknown {
  if (type === "number") {
    const n = typeof value === "number" ? value : Number(value);
    if (Number.isNaN(n)) throw new Error(`Cannot coerce to number: ${value}`);
    return n;
  }
  if (type === "date") {
    const d = new Date(String(value));
    if (Number.isNaN(d.getTime())) throw new Error(`Cannot coerce to date: ${value}`);
    return d.toISOString().slice(0, 10);
  }
  return String(value);
}
```

---

## Top-level resolver

`lib/browser-control/variables/resolver.ts` orchestrates the full flow:

```ts
export async function resolveVariables(args: {
  workflow: { variables: VariableDef[]; targetDomain: string };
  userGoal: string;
  ctx: ToolContext;
}): Promise<ResolvedVariables> {
  const { workflow, userGoal, ctx } = args;

  // 1. Check credential prerequisites.
  for (const v of workflow.variables) {
    if (v.type === "credential" && v.required) {
      const platform = v.credentialPlatform ?? workflow.targetDomain;
      const exists = await checkCredentialExists({
        userId: ctx.session.user.id,
        platform,
      });
      if (!exists) {
        await promptUserForCredentials({ platform, ctx });
        // promptUserForCredentials waits for the user to submit, then returns.
      }
    }
  }

  // 2. Match files.
  const fileResolved: Record<string, unknown> = {};
  const fileMissing: string[] = [];
  for (const v of workflow.variables) {
    if (v.type === "file" || v.type === "fileArray") {
      const matched = matchFiles(v, ctx.recentFiles);
      if (matched.length === 0 && v.required) {
        fileMissing.push(v.name);
      } else if (matched.length > 0) {
        fileResolved[v.name] = v.type === "file" ? matched[0] : matched;
      }
    }
  }

  // 3. Extract text/number/date.
  const { resolved: extracted, missing: extractedMissing } = await extractVariables({
    userGoal,
    variables: workflow.variables,
    ctx,
  });

  // 4. Combined missing list.
  const missing = [...fileMissing, ...extractedMissing];

  // 5. If anything required is missing, prompt the user.
  if (missing.length > 0) {
    const userValues = await promptUserForVariables({
      variables: workflow.variables.filter((v) => missing.includes(v.name)),
      ctx,
    });
    return { ...fileResolved, ...extracted, ...userValues };
  }

  return { ...fileResolved, ...extracted };
}

export type ResolvedVariables = Record<string, unknown>;
```

---

## Prompting the user for missing variables

When required variables can't be resolved automatically, the resolver pauses and asks the user. The prompt is a single AI Element form (one form, all missing fields together) — not multiple back-and-forth chat messages.

```ts
// lib/browser-control/variables/prompt.ts

export async function promptUserForVariables(args: {
  variables: VariableDef[];
  ctx: ToolContext;
}): Promise<Record<string, unknown>> {
  args.ctx.emit({
    kind: "user-input-required" as never,
    fields: args.variables.map((v) => ({
      name: v.name,
      type: v.type,
      label: v.description,
      required: v.required,
    })),
  } as never);

  // Wait for the form submission via the chat-side endpoint.
  return await waitForUserInput({ runId: args.ctx.runId });
}
```

The form is rendered using AI Elements (see [10-ui-transparency.md](./10-ui-transparency.md)). Submission goes to:

```
POST /api/(chat)/api/browser-control/variables
body: { runId, values }
```

The route validates the run is owned by the requesting user, writes values to a short-lived in-memory store keyed by runId, and resolves the `waitForUserInput` promise.

---

## Runtime bindings (output of one step → input of next)

During replay (and during recording), step outputs can be referenced by later steps via `{{bindingName}}`. The bindings map is built up as the workflow runs.

```ts
// lib/browser-control/variables/bindings.ts

export type Bindings = Record<string, unknown>;

export function interpolate(
  template: string,
  resolved: ResolvedVariables,
  bindings: Bindings
): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    if (key in bindings) return String(bindings[key]);
    if (key in resolved) return String(resolved[key]);
    throw new Error(`Unresolved variable: ${key}`);
  });
}

export function interpolateRecord(
  obj: Record<string, unknown>,
  resolved: ResolvedVariables,
  bindings: Bindings
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") {
      out[k] = interpolate(v, resolved, bindings);
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        typeof item === "string" ? interpolate(item, resolved, bindings) : item
      );
    } else if (typeof v === "object" && v !== null) {
      out[k] = interpolateRecord(v as Record<string, unknown>, resolved, bindings);
    } else {
      out[k] = v;
    }
  }
  return out;
}
```

### Example: extract → tool_call → fill

```jsonc
[
  {
    "type": "extract",
    "selector": { "primary": "#listing-price" },
    "outputBinding": "rawPrice",
    "description": "Read the listing price from the page"
  },
  {
    "type": "tool_call",
    "toolId": "code-execution",
    "toolInput": { "task": "compute 5% of {{rawPrice}}" },
    "outputBinding": "commission",
    "description": "Calculate 5% commission"
  },
  {
    "type": "fill",
    "selector": { "primary": "#commission-input" },
    "value": "{{commission}}",
    "description": "Fill commission into the form"
  }
]
```

The interpolator resolves `{{rawPrice}}` from `bindings` (set by step 1), passes the interpolated input into step 2's tool, captures the output as `commission`, and step 3 references it.

---

## Variable scope rules

- **Resolved variables** live for the entire workflow run.
- **Bindings** also live for the entire run; they shadow resolved variables of the same name (later step output wins).
- **Bindings are not persisted** between runs. Each run starts with empty bindings and freshly resolved variables.
- **Cross-workflow bindings are not supported.** A workflow's outputs do not flow into another workflow's inputs without explicit user intervention.

---

## Type checks at boundaries

The resolver returns `Record<string, unknown>`. Replay-time consumers should validate at point of use:

- `interpolate` calls `String(value)` — this is forgiving but loses type fidelity.
- `tool_call` step's `toolInput` is validated by the sub-tool's own Zod schema before execution.
- `fill` step's value becomes a string regardless of source type.
- `upload` step uses `ToolInputFile[]` — the resolver guarantees this type for `file` / `fileArray` variables.

If a hand-authored workflow needs strict typing on resolved variables, it declares `inputSchema: z.object({...})` and the runner parses against it (see [04-tier-1-hand-authored.md](./04-tier-1-hand-authored.md)).

---

## What variable resolution is NOT

- Not a place to inject secrets — those go through the credential injector.
- Not a place to rename or transform values — the manifest's variable name is the canonical key.
- Not idempotent across runs — each run re-resolves from scratch (this is intentional; a workflow can be re-used with different inputs).
- Not a sandbox — the user's goal text is treated as untrusted input and goes through the LLM, but the resolved values are NOT executed; they are interpolated as strings into selectors and form fills.
