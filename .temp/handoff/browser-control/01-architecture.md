# 01 — Architecture

This document describes the system architecture of the Browser Control feature: components, data flow, and key technology decisions.

---

## High-level diagram

```
┌─────────────────────────────────────────────────────────────────────┐
│                         OI Chat (Frontend)                           │
│  ┌─────────────────────┐   ┌──────────────────────────────────────┐ │
│  │  Tool progress UI   │   │  Live browser iframe (Browserbase)   │ │
│  │  (steps, thinking)  │   │  + thinking overlay (AI Elements)    │ │
│  └──────────┬──────────┘   └──────────────────────────────────────┘ │
└─────────────┼────────────────────────────────────────────────────────┘
              │ data-tool-progress stream
┌─────────────▼────────────────────────────────────────────────────────┐
│                      app/(chat)/api/chat/route.ts                     │
│                       (existing chat API route)                       │
└─────────────┬────────────────────────────────────────────────────────┘
              │ tool call: web-automation
┌─────────────▼────────────────────────────────────────────────────────┐
│             lib/tools/definitions/web-automation.ts                   │
│             (the OI catalog tool — thin wrapper)                      │
└─────────────┬────────────────────────────────────────────────────────┘
              │ delegates to
┌─────────────▼────────────────────────────────────────────────────────┐
│              lib/browser-control/router.ts                            │
│         Tier router — decides Tier 1 / 2 / 3                          │
└─────┬─────────────────┬──────────────────────────────┬────────────────┘
      │ Tier 1          │ Tier 2                       │ Tier 3
┌─────▼──────┐   ┌──────▼─────────────┐   ┌────────────▼──────────────┐
│ Hand-      │   │ Replay engine      │   │ Stagehand discovery       │
│ authored   │   │ (Playwright)       │   │ (Mastra orchestrator      │
│ registry   │   │                    │   │  agent + Stagehand)       │
│ (in repo)  │   │ on failure ───────►│──►│ self-heals from step N    │
└─────┬──────┘   └──────┬─────────────┘   └────────────┬──────────────┘
      │                 │                              │
      └─────────────────┼──────────────────────────────┘
                        │ all tiers run on
                ┌───────▼──────────┐
                │  Browserbase     │
                │  (cloud browser) │
                └───────┬──────────┘
                        │ writes to
                ┌───────▼────────────────────────────────────┐
                │  Postgres (Drizzle)                         │
                │  - BrowserWorkflow                          │
                │  - WorkflowRun                              │
                │  - PlatformCredential   (encrypted)         │
                │  - PlatformSession      (encrypted)         │
                └─────────────────────────────────────────────┘
```

---

## Module layout

All new code lives under `lib/browser-control/`. Existing modules that integrate are noted with their current paths.

```
lib/browser-control/
├── index.ts                   # public entry: runWebAutomation(input, ctx)
├── router.ts                  # tier router (Tier 1 → 2 → 3 decision)
├── types.ts                   # shared types: Workflow, Step, Variable, etc.
├── config.ts                  # all tunable values (see 12-config-and-guardrails.md)
│
├── hand-authored/
│   ├── registry.ts            # in-memory registry of Tier 1 workflows
│   ├── types.ts               # HandAuthoredWorkflow type
│   └── workflows/
│       └── *.ts               # one file per hand-authored workflow
│
├── replay/
│   ├── engine.ts              # Tier 2 replay engine (Playwright)
│   ├── selectors.ts           # selector resolution with fallbacks
│   └── self-healing.ts        # hand-off to Tier 3 when a step fails
│
├── discovery/
│   ├── stagehand-runner.ts    # Stagehand session setup & teardown
│   ├── recorder.ts            # captures actions for later replay
│   ├── sanitizer.ts           # converts recorded values to {{variables}}
│   └── validator.ts           # post-run AI self-validation
│
├── orchestration/
│   ├── agent.ts               # the BrowserOrchestratorAgent (Mastra)
│   ├── tools.ts               # browser_act, browser_extract, etc.
│   └── sub-tools.ts           # adapters that call OI catalog tools
│
├── credentials/
│   ├── vault.ts               # AES-256-GCM encrypt/decrypt
│   ├── inject.ts              # raw page.fill() — never touches AI
│   └── prompt.ts              # first-run credential collection UI
│
├── sessions/
│   ├── persist.ts             # save session cookies (encrypted)
│   ├── restore.ts             # apply cookies before run
│   └── validate.ts            # detect expiry, trigger re-auth
│
├── variables/
│   ├── extractor.ts           # AI-extract variables from user message
│   ├── resolver.ts            # combine vault + files + AI extraction
│   └── bindings.ts            # runtime variable bindings (step output → next step)
│
├── browser/
│   ├── browserbase-client.ts  # Browserbase SDK wrapper, session lifecycle
│   ├── live-view.ts           # generates iframe URL for the chat UI
│   └── playwright-attach.ts   # attaches Playwright to a Browserbase session
│
├── persistence/
│   ├── workflows.ts           # CRUD on BrowserWorkflow
│   ├── runs.ts                # CRUD on WorkflowRun
│   └── matching.ts            # domain + intent similarity lookup
│
└── ui-events/
    ├── emitter.ts             # adapter for ctx.emit progress events
    └── live-view-payload.ts   # builds the "live browser" UI artifact

# existing locations referenced by this feature:
lib/mastra/agents/             # add browser-orchestrator there
lib/mastra/workflows/          # add browser-discovery, browser-replay there
lib/mastra/index.ts            # register the new agents/workflows
lib/tools/definitions/         # add web-automation.ts (the catalog tool)
lib/tools/registry.ts          # register web-automation tool
lib/tools/manifest.ts          # add manifest entry
lib/db/schema.ts               # add the four new tables
app/api/cron/                  # add browser-workflow-cleanup route
```

---

## Request lifecycle

A single web-automation request flows through the system as follows:

### Step 1 — User message → tool selection
The user sends a message in the chat. The chat model decides whether to call the `web-automation` tool (per the existing AI SDK tool-calling flow). The catalog tool is registered and described via `lib/tools/manifest.ts` and `lib/tools/registry.ts`.

### Step 2 — Tool invocation
The chat route (`app/(chat)/api/chat/route.ts`) calls `web-automation` with structured input: `{ goal: string, targetHints?: string[] }`. The tool implementation is in `lib/tools/definitions/web-automation.ts`. This file is a thin wrapper — all logic lives under `lib/browser-control/`.

### Step 3 — Routing
`lib/browser-control/router.ts` performs the following in order:

1. **Tier 1 lookup**: scan the in-memory hand-authored registry for a `(domain, intent)` exact match. If hit, return the workflow.
2. **Tier 2 lookup**: query `BrowserWorkflow` rows where `targetDomain` matches and `status = 'active'`. Score intent similarity. If best score ≥ threshold (default `0.85`, configurable), return that workflow.
3. **Tier 3 fallback**: no match — proceed to discovery.

See [03-tier-routing.md](./03-tier-routing.md) for the matching algorithm.

### Step 4 — Variable resolution
Before any execution, the resolver gathers the values required by the matched workflow (or by the discovery prompt for Tier 3):

- Credentials → fetched from the encrypted vault by `(userId, platformDomain)`.
- Files → matched against `ctx.recentFiles` from the chat session.
- Text/number/date → extracted from the user's message by an extraction agent.
- Anything missing → the chat pauses and asks the user.

See [09-variables-and-resolution.md](./09-variables-and-resolution.md).

### Step 5 — Browser session setup
`lib/browser-control/browser/browserbase-client.ts` creates a Browserbase session, returns the `liveViewUrl`, and the OI tool emits a `live-view` artifact event so the chat UI opens the live browser panel. The same session is used for Tier 1, 2, or 3.

If a `PlatformSession` exists for `(userId, platformDomain)`, its cookies are restored before the first navigation. See [08-credentials-and-sessions.md](./08-credentials-and-sessions.md).

### Step 6 — Execution

- **Tier 1**: hand-authored Playwright function runs against the session.
- **Tier 2**: replay engine iterates steps, resolving selectors and injecting variables. On any step failure → self-heal (Step 7).
- **Tier 3**: Mastra orchestrator agent uses Stagehand to drive the browser, with the recorder capturing every action.

Throughout execution, every step emits a `data-tool-progress` event (existing system) plus extended `live-view` and `thinking` events (new — see [10-ui-transparency.md](./10-ui-transparency.md)).

### Step 7 — Self-healing (Tier 2 failure path)
When Tier 2 fails at step N:

1. The replay engine emits a `step-failed` event but does NOT close the browser.
2. Control hands over to a Stagehand session attached to the same Browserbase session (browser state preserved).
3. Stagehand resumes the workflow from step N onward, given the original goal and the steps that already succeeded.
4. On success, the workflow is updated: steps from N onward are replaced, `versionNumber` is incremented, the prior version is archived.

See [13-failure-recovery.md](./13-failure-recovery.md).

### Step 8 — Validation (Tier 3 only)
After Tier 3 completes, a validator agent inspects the final page state and asks: "did the original goal complete?" If yes, the workflow is sanitized, parameterized, and saved to `BrowserWorkflow` with `trustLevel = 'unverified'`. If no, the run is logged but no workflow is saved.

See [14-validation-and-trust.md](./14-validation-and-trust.md).

### Step 9 — Persistence and TTL
Every run produces a `WorkflowRun` row regardless of tier or outcome. Successful Tier 1/2 runs update the workflow's `lastUsedAt`. The cleanup cron soft-deletes workflows where `lastUsedAt` is older than 30 days. See [15-ttl-and-cleanup.md](./15-ttl-and-cleanup.md).

### Step 10 — Session teardown
The Browserbase session is closed. Cookies are extracted and saved (encrypted) to `PlatformSession` for next-run reuse. The live-view iframe in the UI receives a `completed` event and dims out.

---

## Why these technology choices

This section justifies the locked-in tech stack for future maintainers.

### Stagehand for Tier 3
Stagehand is built specifically for "AI-driven browser automation that produces reusable Playwright actions." It exposes three primitives:
- `page.observe(instruction)` — returns candidate actions without executing.
- `page.act(instruction)` — executes a natural-language action.
- `page.extract(schema)` — returns structured data from the page.

Crucially, Stagehand returns the underlying Playwright selectors and actions it used. This is what makes Tier 3 → Tier 2 transfer learning possible. No competing library does this as cleanly.

### Browserbase for infrastructure
- Purpose-built for headless Chromium at scale.
- First-class anti-bot (residential IPs, fingerprint resistance) — important because OI is automating real platforms.
- `liveViewUrl` is a public-pattern feature: a URL that streams the live browser to an iframe, which is exactly what we want for transparency.
- Native Stagehand integration.
- Vercel Sandbox is GA but Browserbase is the right fit for this workload (browser-specific, not general code execution).

### Mastra for orchestration
- Already in the project (`@mastra/core`).
- Native support for agents-as-tools, which is what we need for sub-process calls (e.g., the orchestrator agent calls `code-execution` as a tool when it needs to do math mid-workflow).
- Workflow primitives map cleanly onto our two phases (discover and replay).

### Playwright for Tier 1/2 replay
- Already in the project.
- Underlying driver of Stagehand, so a Tier 2 replay can attach to the same Browserbase session that a Tier 3 self-heal would take over.
- Industry-standard. Hand-authored workflows in TypeScript will be familiar to any engineer.

### Drizzle ORM
Already the project's standard. No new ORM dependency.

### Native Node `crypto` for the vault
AES-256-GCM is built into Node. No third-party crypto library needed (and adding one would be a security-review red flag).

---

## Concurrency and durability

The system is designed to handle multiple enterprise users running heavy workflows simultaneously. Concrete durability properties:

- **Session isolation**: each run owns a dedicated Browserbase session. No shared state between concurrent users.
- **Vault isolation**: credentials are scoped to `(userId, platformDomain)`. Concurrent reads are safe.
- **Workflow writes**: `BrowserWorkflow` writes (post-discovery save, post-self-heal update) use optimistic locking on `versionNumber`. Two simultaneous Tier 3 runs that produce slightly different workflows result in two saved versions — the matcher picks the most-used one.
- **Run record writes**: `WorkflowRun` inserts are append-only and partitioned by chat. No write contention.
- **No global locks**: nothing in the system requires cross-user serialization.

Quotas, timeouts, and concurrency limits are all configurable via env var. See [12-config-and-guardrails.md](./12-config-and-guardrails.md).

---

## Tier system in the OI tool catalog vs. tier system inside this feature

There are **two separate tier systems** — do not confuse them:

1. **OI tool tier** (defined in `lib/tools/types.ts` as `ToolTier`): tags how the tool is implemented. Values: `hand-authored` | `cached` | `browser-use`. The `web-automation` tool is registered as `browser-use` because *as a catalog tool* it uses a live browser.

2. **Browser Control internal tier** (this feature): tags how a specific *workflow execution* runs. Values: `tier-1` | `tier-2` | `tier-3`. This is internal to the feature and not exposed to the chat-level tool system.

When the docs in this folder say "Tier 1/2/3", they mean the **internal tier**, not the catalog's `ToolTier`.
