# Adding a new skill

Skills are **AI SDK tools** defined in TypeScript. The model sees them by `id`, calls them with structured input (Zod), and the chat UI shows **live progress** via `data-skill-progress` stream parts.

## 1. Create the skill module

Add `lib/skills/skills/<your-skill-id>.ts` and export a `Skill` object that satisfies `Skill` in `types.ts`:

| Field | Purpose |
| --- | --- |
| `id` | Tool name the model uses. **Kebab-case**, no slashes. Must match manifest and import name in the registry. |
| `name` | Short title in the UI (sentence case). |
| `description` | One line for the model: what the skill does. |
| `whenToUse` | When the model should pick this skill (verb-first). |
| `category` | One of `research`, `analysis`, `automation`, `writing`, `data`, `ops`, `general` (drives UI color). |
| `tier` | `hand-authored`, `cached`, or `browser-use` (see `DESIGN_PHILOSOPHY.md` for meaning). |
| `inputSchema` | Zod object: arguments the model must supply. Use `.describe()` on fields for better tool use. |
| `execute` | `(input, ctx) => Promise<unknown>` — return value is passed back to the model. |

**Templates in this repo**

- **Single-step / no orchestration** — see `skills/summarize.ts`: wrap work in `step()` from `runtime.ts` for automatic step progress.
- **Mastra workflow** — see `skills/research.ts`: run a workflow registered in `lib/mastra/index.ts`. Workflows and agents can call `emitProgress` / `step` from `lib/skills/runtime.ts` so progress reaches the UI through the skill’s `AsyncLocalStorage` emitter.

## 2. Register the skill (server)

In `lib/skills/registry.ts`:

1. Import your skill.
2. Append it to the `skills` array.

The registry turns each entry into a tool in `buildSkillTools()` and includes it in `getSkillsCatalogPrompt()` (system prompt).

## 3. Update the client manifest

In `lib/skills/manifest.ts`, add a matching `SkillManifestEntry` to `skillManifest` (same `id`, `name`, `category`, `tier` as the `Skill`).

This file is **client-safe** (no server-only imports). The chat UI uses it for labels and `isSkillId()` without bundling execution code. **Keep it in sync** with the registry.

## 4. Progress and context (`SkillContext`)

Inside `execute` you get:

- **`ctx.emit(event)`** — stream a `SkillProgressEvent` (e.g. `plan`, `step`, `log`, `artifact`, `completed`).
- **`ctx.step(meta, fn)`** — same as the standalone `step()` in `runtime.ts` (wraps a unit of work with running/done/failed events).
- **`emitProgress` from `runtime.ts`** — use from deep helpers; works only while `execute` runs (AsyncLocalStorage).
- **`ctx.session`**, **`ctx.modelId`**, **`ctx.runId`**, **`ctx.dataStream`** — session, model, run id (tool call id), and the UI stream writer for custom parts if needed.

The registry already emits `started` and `completed` / `failed` around your `execute`; you add the in-between detail.

## 5. Checklist

- [ ] `lib/skills/skills/<id>.ts` exports `const <id>Skill: Skill<...>`.
- [ ] Skill added to `skills` in `lib/skills/registry.ts`.
- [ ] Entry added to `skillManifest` in `lib/skills/manifest.ts`.
- [ ] If using Mastra: agent/workflow created, registered in `lib/mastra/index.ts`, then referenced from the skill’s `execute`.

No change is required in the chat API route beyond what the registry already does: it spreads `buildSkillTools()` into the model’s tools when tools are supported.

## Code execution skill notes

`code-execution` accepts Python source from the model, runs it in a sandbox,
and uploads generated files to Vercel Blob. Files are tracked in the
`GeneratedFile` Postgres table and served through an authorized download route.

### Input contract

```ts
{
  code: string;                        // Self-contained Python 3 source.
  requirements?: string[];             // Optional pip packages, allowlisted.
  outputFormat?:                       // Validation hint; aborts when no file is produced.
    "docx" | "xlsx" | "pptx" | "pdf" | "csv" | "json" |
    "html" | "markdown" | "image" | "text" | "none";
  summary?: string;                    // One-line UI subtitle.
}
```

The model is responsible for writing valid Python. There is no internal
"description → code" generator; that indirection caused mismatches between the
top-level prompt and the resulting code. The system prompt
(`lib/ai/prompts.ts → codeExecutionGuide`) carries the sandbox conventions and
library catalog so the agent can produce correct code in one shot.

### Runtimes

| Environment | Runner | Library policy |
|---|---|---|
| `VERCEL=1` or `CODE_EXEC_RUNTIME=sandbox` | `code-execution/sandbox-runner.ts` — Vercel Sandbox microVM | Pre-installed catalog + on-demand pip from a curated allowlist |
| Local dev (default) | `code-execution/python-runner.ts` — `spawn("python3")` in tmpdir | Stdlib-only; `ASSISTANT_STRICT_IMPORTS=1` enforces an import allowlist |

**Why two runners.** The Vercel Sandbox microVM is a real isolation boundary
(separate kernel, ephemeral filesystem, network policy). It can safely host
`pandas`, `numpy`, `matplotlib`, `python-docx`, `reportlab`, etc. The host
runner used in `pnpm dev` is just a child process on your laptop with POSIX
rlimits — broadening it to the full library set would let user code touch your
machine. We keep that runner stdlib-only so dev iteration is fast and any
"works locally" signal still proves the script is portable enough for the
sandbox runner.

To exercise the sandbox path locally during development, set
`CODE_EXEC_RUNTIME=sandbox` and provide `VERCEL_TOKEN`, `VERCEL_TEAM_ID`,
`VERCEL_PROJECT_ID` in `.env.local` (see `.env.example`).

### Library catalog

Defined in `code-execution/config.ts`:

- **`PREINSTALLED_PYTHON_PACKAGES`** — installed on every sandbox cold-start
  with version pins. Covers the 80% case for data analysis and document
  creation: `numpy`, `pandas`, `matplotlib`, `Pillow`, `python-docx`,
  `openpyxl`, `reportlab`, `pypdf`, `python-pptx`, `markdown`,
  `beautifulsoup4`, `lxml`.
- **`INSTALLABLE_PYTHON_PACKAGES`** — broader curated allowlist. The model can
  request any of these via `requirements: ["scipy", "seaborn", ...]` and the
  sandbox runner pip-installs them before running user code.
- **`validatePackageName(raw)`** — canonicalises and rejects anything not on
  one of the two lists. Unknown / typo-squat names abort the run before
  install.

To add a package, edit `INSTALLABLE_PYTHON_PACKAGES` (or
`PREINSTALLED_PYTHON_PACKAGES` with a pin). Verify the canonical PyPI name and
that prebuilt manylinux wheels exist; sandboxes do not ship build toolchains
for native compilation.

### Security constraints

- **Network gating (sandbox)**: the microVM boots with `networkPolicy.allow`
  scoped to PyPI hosts only (`pypi.org`, `*.pythonhosted.org`). After install
  completes, `sandbox.updateNetworkPolicy("deny-all")` is called before user
  code runs. User code therefore never has any outbound access.
- **Filesystem fence**: `assistant_runtime.py` wraps `open()` so writes are
  redirected into `outputs/` regardless of the filename the script passes
  (including absolute paths like `/tmp/x.docx`). Reads to absolute paths
  outside `outputs/` are rejected.
- **Disabled foot-guns**: `subprocess.{Popen,run,call,check_call,check_output}`
  are monkey-patched to raise. `input()` and `__import__()` (when
  `ASSISTANT_STRICT_IMPORTS=1`) are similarly fenced.
- **Env lockdown (host runner)**: `spawn` receives only `PATH`, `LANG`,
  `LC_ALL`, `HOME`, `PYTHONNOUSERSITE`, `PYTHONDONTWRITEBYTECODE`,
  `PYTHONHASHSEED`, `ASSISTANT_STRICT_IMPORTS`. No secrets leak to the child.
- **Per-user quota** (`code-execution/quota.ts`): Redis-backed concurrency cap
  (`maxConcurrentPerUser`) and daily run cap (`maxRunsPerUserPerDay`). No-ops
  when `REDIS_URL` is unset, so production deployments must set it.

### Storage rules

- Do not return binary outputs inline in tool results or message attachments.
  Return `StoredGeneratedFile` metadata only.
- Each stored file exposes both `downloadUrl` (absolute, given to the model)
  and `downloadPath` (relative `/api/files/:id`, given to the chat UI for
  in-app downloads).
- Output size caps live in `code-execution/config.ts` and should be sized to
  your Blob storage budget.
- All generated files are persisted to Postgres (`GeneratedFile` table). Blob
  deletion is driven from DB rows — never from `list()` alone.
- The authorized download route (`app/(chat)/api/files/[id]/route.ts`) checks
  session ownership before proxying the blob. Raw blob URLs are never returned
  to the model or UI.

### Retention cron

`app/api/cron/code-execution-retention/route.ts` runs daily at 03:00 UTC
(configured in `vercel.json`). It:

1. Queries all distinct `userId` values from `GeneratedFile`.
2. For each user, marks rows older than `retentionDays` or beyond
   `retentionMaxFilesPerUser` (newest-first) for deletion.
3. Deletes the blob URLs from Vercel Blob and the rows from Postgres
   atomically.

Secure the cron with `CRON_SECRET` in your environment (Vercel sets the
`Authorization: Bearer <secret>` header automatically for cron invocations
when the env var is present).
