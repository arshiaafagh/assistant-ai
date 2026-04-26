# Adding a new tool

The catalog **tools** are **AI SDK tools** defined in TypeScript. The model sees them by `id`, calls them with structured input (Zod), and the chat UI shows **live progress** via `data-tool-progress` stream parts.

## 1. Create the tool module

Add `lib/tools/definitions/<your-tool-id>.ts` and export a `Tool` object that satisfies `Tool` in `types.ts`:

| Field | Purpose |
| --- | --- |
| `id` | Kebab-case name. Must match the AI SDK tool name. |
| `name` | User-facing label in the chat UI. |
| `description` | One line for the model: what the tool does. |
| `whenToUse` | When the model should pick this tool (verb-first). |
| `category` / `tier` | Visual treatment (see `types.ts` and `manifest.ts`). |
| `inputSchema` | Zod object the model must satisfy. |
| `execute` | Your logic. Use `ctx.emit`, `ctx.step`, `ctx.dataStream` as needed. |

Patterns:

- **Single-step / no orchestration** — see `definitions/summarize.ts`: wrap work in `step()` from `runtime.ts` for automatic step progress.
- **Mastra workflow** — see `definitions/research.ts`: run a workflow registered in `lib/mastra/index.ts`. Workflows and agents can call `emitProgress` / `step` from `lib/tools/runtime.ts` so progress reaches the UI through the tool’s `AsyncLocalStorage` emitter.

## 2. Register the tool (server)

In `lib/tools/registry.ts`:

1. Import your tool.
2. Append it to the `tools` array.

The registry turns each entry into a model tool in `buildRegistryTools()` and includes it in `getToolCatalogPrompt()` (system prompt).

## 3. Client manifest (required)

In `lib/tools/manifest.ts`, add a matching `ToolManifestEntry` to `toolManifest` (same `id`, `name`, `category`, `tier` as the `Tool`).

This file is **client-safe** (no server-only imports). The chat UI uses it for labels and `isRegisteredToolId()` without bundling execution code. **Keep it in sync** with the registry.

## 4. Progress and context (`ToolContext`)

- **`ctx.emit(event)`** — stream a `ToolProgressEvent` (e.g. `plan`, `step`, `log`, `artifact`, `completed`).
- **`ctx.step({ id, title }, fn)`** — wrap async work; emits step lifecycle for the UI.
- **`ctx.dataStream`** — for writing other UI stream parts (rare; code execution uses it for files).

## Checklist

- [ ] `lib/tools/definitions/<id>.ts` exports `const <id>Tool: Tool<...>`.
- [ ] Tool added to `tools` in `lib/tools/registry.ts`.
- [ ] Entry added to `toolManifest` in `lib/tools/manifest.ts`.
- [ ] If using Mastra: agent/workflow created, registered in `lib/mastra/index.ts`, then referenced from the tool’s `execute`.

No change is required in the chat API route beyond what the registry already does: it spreads `buildRegistryTools()` into the model’s tools when tools are supported.

## Code execution tool notes

See `definitions/code-execution.ts` and `code-execution/` for sandbox, quotas, and storage.
