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

- **Single-step / no orchestration** - see `definitions/summarize.ts`: wrap work in `ctx.step()` for automatic step progress.
- **Multi-step orchestration** - see `definitions/research.ts`: emit an up-front `plan`, wrap each meaningful unit in `ctx.step()`, and return a compact structured result.
- **Code execution wrapper** - see `definitions/code-execution.ts`: accept a user task, route to a planning model, generate sandbox-safe Python internally, validate requirements, then execute.

Model use:

- Do not hardcode model ids in tools.
- Do not use `ctx.modelId` for internal generation; it is the chat model that invoked the tool, not necessarily the best tool model.
- Use `ctx.selectModelForTask(...)` when model selection should be shown as its own progress step.
- Use `ctx.generateTextWithModelRouter(...)` for one-shot routed text generation.
- If a tool runs generated code, SQL, shell-like tasks, browser automation, or another executable plan, accept the user's goal as input and generate the executable plan inside the tool after routing. Do not ask the chat model to pass executable code directly.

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
- **`ctx.selectModelForTask(task)`** — choose a configured model from `lib/ai/model-router.ts` for this tool's internal model work.
- **`ctx.generateTextWithModelRouter(request)`** — select a model and run one routed text generation call.
- **`ctx.dataStream`** — for writing other UI stream parts (rare; code execution uses it for files).

## Checklist

- [ ] `lib/tools/definitions/<id>.ts` exports `const <id>Tool: Tool<...>`.
- [ ] Tool added to `tools` in `lib/tools/registry.ts`.
- [ ] Entry added to `toolManifest` in `lib/tools/manifest.ts`.
- [ ] If using Mastra: agent/workflow created, registered in `lib/mastra/index.ts`, then referenced from the tool’s `execute`.

No change is required in the chat API route beyond what the registry already does: it spreads `buildRegistryTools()` into the model’s tools when tools are supported.

## Code execution tool notes

See `definitions/code-execution.ts` and `code-execution/` for sandbox, quotas, and storage.

## Specialized wrappers over code execution

For domain tools such as spreadsheet analysis, keep the sandbox runner, package
policy, quotas, and generated-file storage in `code-execution/`, then expose a
thin model-facing tool with a narrower schema. See `docs/tool-orchestration.md`
and `definitions/spreadsheet-analysis.ts`.

# Adding a new tool skill

Tool skills are markdown playbooks that get injected into a tool's planning
prompt **only when relevant**. They live in `tool-skills/<id>/SKILL.md`. The
resolver in `lib/tools/skills/index.ts` is **generic** — it never references
specific skill ids. Skills are self-describing via YAML frontmatter, so adding
or changing a skill is a content-only change.

## 1. Create the folder

`tool-skills/<your-skill-id>/SKILL.md`. The folder name is the skill id.

## 2. Write the frontmatter

```yaml
---
name: your-skill-name
description: "One-line description shown to skill-aware tools."
applies_to:
  tools: [code-execution, spreadsheet-analysis]
  default_for_tools: []
  output_formats: [pdf, image]
  match_regex: "\\b(diagram|flowchart|architecture)\\b"
---
```

| Field | Purpose |
| --- | --- |
| `tools` | Tools that may receive this skill. Must match registered tool ids. |
| `default_for_tools` | Subset of `tools` that **always** receive it (no goal/output check). Use sparingly. |
| `output_formats` | Lower-case output hints (e.g. `xlsx`, `pdf`, `html`). The skill attaches when the tool's `outputHint` matches. |
| `match_regex` | Optional case-insensitive regex against `${goal}\n${outputHint}`. Use as a fallback when there's no clean output hint. |

A skill attaches when **(a)** the tool is in `default_for_tools`, **OR**
**(b)** the tool is in `tools` AND (`output_formats` matches OR `match_regex`
matches).

## 3. Write the body

Everything below the frontmatter is the skill markdown injected into the
tool's planner prompt via `formatToolSkillsForPrompt(...)`. Keep the body
focused, runtime-aware, and free of references to assets/scripts the sandbox
cannot access.

## 4. Use it from a tool (one line)

Inside the tool's `execute`, call `resolveToolSkills`:

```ts
import { resolveToolSkills } from "@/lib/tools/skills";

const selectedSkills = await ctx.step(
  { id: "skills", title: "Select tool skills" },
  () => resolveToolSkills({ context: ctx, goal, outputHint, toolId: "<your-tool-id>" })
);
```

Then pass `selectedSkills` into your planner prompt and call
`formatToolSkillsForPrompt(selectedSkills)`.

That's it. No edits to the resolver are required when adding new skills or new
skill-aware tools.

## Skill checklist

- [ ] `tool-skills/<id>/SKILL.md` exists.
- [ ] Frontmatter contains a valid `applies_to:` block.
- [ ] Body is sandbox-safe and references only available packages/helpers.
- [ ] If a new tool consumes skills, it calls `resolveToolSkills` and
      `formatToolSkillsForPrompt` in its planner.

## Skills vs org procedures

Tool **skills** (this directory and `tool-skills/`) describe *technical capability* — how to use a tool effectively. They live on the filesystem, are global, and are matched per-tool-call.

**Org procedures** are a separate concept: admin-authored markdown stored in the DB, scoped to an organization, describing *business logic* (how a specific org wants tasks done). Procedures are injected into the planner system prompt at plan time, not at tool-execution time.

Procedures *cite* skills by id (`@skill:<slug>`) so the planner knows which technical capabilities a procedure depends on. The two layer cleanly: procedures sit on top of skills.

See [`/docs/features/org-procedures/PLAN.md`](../../docs/features/org-procedures/PLAN.md) for the full procedure design.
