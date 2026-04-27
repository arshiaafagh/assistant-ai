# Tool Orchestration Notes

## Pattern

Use specialized catalog tools as the model-facing API, but keep shared execution
concerns centralized.

- Tool surface: `lib/tools/definitions/<tool-id>.ts`
- Shared sandbox/files/quotas: `lib/tools/code-execution/*`
- Model routing: `lib/ai/model-router.ts`
- Client-safe tool metadata: `lib/tools/manifest.ts`
- Server tool registration: `lib/tools/registry.ts`

This avoids one oversized tool prompt while preventing each feature from owning
its own sandbox, package policy, storage path, quota logic, and progress wiring.

## Code Execution

`code-execution` is the general Python sandbox tool. It accepts a user task,
routes to a planning model, asks that model for one sandbox-safe Python script,
validates package requirements, executes the script, and stores generated files.

The chat model must not pass raw Python into this tool. Keeping code generation
inside the tool lets the tool router pick a stronger model when the task needs
code generation, documents, charts, or data work.

## Spreadsheet Analysis

`spreadsheet-analysis` is a specialized wrapper over the shared Python runner.

Flow:

1. Read recent uploaded CSV, JSON, XLS, or XLSX files from `ToolContext`.
2. Fetch the uploaded files server-side.
3. Ask the model router to choose a model for spreadsheet script planning via
   `ToolContext`.
4. Ask the selected model for a single Python script.
5. Validate requested Python packages through the existing allowlist.
6. Run the script through the shared code execution runner with input files.
7. Store generated result files through the existing generated-file storage.

The tool intentionally does not accept arbitrary remote file URLs. If the model
passes `files`, the URLs must match files already attached in the conversation.

For local end-to-end spreadsheet testing, use `CODE_EXEC_RUNTIME=sandbox` with
the Vercel Sandbox env vars. The host runner is intentionally stdlib-only.

## Model Routing

`lib/ai/model-router.ts` owns the central model catalog. Each entry describes:

- provider
- cost tier
- strengths
- tradeoffs
- required env vars, when applicable

Tools should use `ctx.selectModelForTask(...)` or
`ctx.generateTextWithModelRouter(...)` instead of hardcoding provider/model IDs
or reusing the chat model. The registry automatically fills in the current tool
id when a tool does not provide one.

The router uses a cheap selector model
(`MODEL_ROUTER_MODEL_ID`, default `mistral/mistral-small`) to choose from
configured candidates. If the selector fails, the router falls back to a
deterministic strengths/cost match.

Provider keys only enable catalog entries. For example, `ANTHROPIC_API_KEY`
enables Anthropic candidates such as `claude-sonnet-4-6`, but tools do not
hardcode that model.

## Tool Skills

Skills are markdown playbooks injected into a tool's planner prompt when they
are relevant to the current run. Each skill lives at
`tool-skills/<id>/SKILL.md` and declares its own attachment rules in YAML
frontmatter:

```yaml
applies_to:
  tools: [code-execution, spreadsheet-analysis]
  default_for_tools: [spreadsheet-analysis]
  output_formats: [xlsx, csv]
  match_regex: "\\b(xlsx|csv|excel)\\b"
```

The resolver (`lib/tools/skills/index.ts`) is generic and content-driven: it
never references specific skill ids. To add a new skill, drop a folder into
`tool-skills/`. To make a tool skill-aware, call `resolveToolSkills(...)` in
the tool's planner step and pass the result into
`formatToolSkillsForPrompt(...)`. See `lib/tools/README.md`'s
"Adding a new tool skill" section for the full authoring guide.

## Logging

Temporary production-debug logging uses stable prefixes:

- `[SPREADSHEET_ANALYSIS]`
- `[MODEL_ROUTER]`

Do not log API keys, full generated code, or uploaded file contents. Log run IDs,
model IDs, file metadata, code length, package names, and output file metadata.

Remove or downgrade these logs once the tool has proven stable in production.
