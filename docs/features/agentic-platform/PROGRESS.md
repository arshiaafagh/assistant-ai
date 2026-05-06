# Durable Agentic Platform — Progress Tracker

> **For subagents:** Read this file to track what's done and what you own. Full design details in [PLAN.md](PLAN.md). Sibling feature (org procedures): [`/docs/features/org-procedures/PROGRESS.md`](../org-procedures/PROGRESS.md).
> Mark items `[x]` as you complete them. Link to commit hashes if helpful.
>
> **Ownership protocol:** to claim a phase, change `Owner: _unassigned_` to `Owner: <your-handle>` and push that commit *before* any code edits. See PLAN.md §0.1.

---

## Phase 0 — Feature flags and scaffolding
**Status:** ✅ Complete

- [x] `lib/feature-flags.ts` — `TASKS_ENABLED`, `ALLOW_OPUS`
- [x] `docs/features/agentic-platform/` — feature docs directory
- [x] `docs/features/agentic-platform/README.md` — feature overview
- [x] `docs/features/agentic-platform/PROGRESS.md` — this tracker
- [x] `docs/features/agentic-platform/PLAN.md` — full plan
- [x] `AGENTS.md` — updated with reference to feature docs

---

## Phase 0.5 — Operational prerequisites
**Owner:** claude | **Status:** ✅ Complete | **Blocks:** P1

See PLAN.md §0.5 for full setup.

### Provider accounts
- [x] Inngest Cloud account created (prod only); `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` captured
- [x] Upstash Redis provisioned via Vercel Marketplace; `KV_REST_API_URL`, `KV_REST_API_TOKEN`, `KV_URL` set in Vercel env
- [x] AI Gateway access verified; meta-router can call `mistral/mistral-small-latest`

### Local dev
- [x] `npx inngest-cli@latest dev` runs against `http://localhost:8288` and discovers the Next.js handler
- [x] `package.json` script `inngest:dev` added (`"inngest:dev": "npx inngest-cli@latest dev"`)
- [x] Local Upstash dev DB created (free tier) for parity with prod wire format

### .env.example bootstrap
- [x] All env vars from PLAN.md §0.5.6 added with explanatory comments

### Cost cap & schedule defaults
- [x] `TASK_DEFAULT_MAX_COST_MICROS` default 50000 confirmed (enforced in `lib/agents/usage-tracker.ts` P3; documented in `.env.example`)
- [x] `USER_DEFAULT_DAILY_CAP_MICROS` default 5000000 confirmed (same)
- [x] Schedule default timezone `UTC` confirmed (documented in PLAN.md §0.5.5; enforced in `task_schedule` schema P1)

---

## Phase 1 — Data model + Inngest infra
**Owner:** claude | **Status:** ✅ Complete | **Blocks:** Everything else

### Schema (`lib/db/schema.ts`)
- [x] `task` table (uuid PK, userId, chatId, parentTaskId, triggerKind enum, scheduleId, goal, status enum, tier, approvalRequiredAt, approvedAt, approvedByUserId, plan json, result json, error, inngestRunId, channelId, costUsdMicros, tokensInput, tokensOutput, **maxCostUsdMicros**, startedAt, completedAt, createdAt, updatedAt + indexes)
- [x] `task_step` table (uuid PK, taskId FK→task CASCADE, nodeId, parentNodeId, kind enum, toolId, modelId, status enum, input json, output json, error, tokensInput, tokensOutput, costUsdMicros, attemptCount, startedAt, completedAt + unique index on (taskId, nodeId))
- [x] `task_event` table (uuid PK, taskId FK→task CASCADE, seq int, kind text, payload json, createdAt + unique index on (taskId, seq))
- [x] `task_schedule` table (uuid PK, userId FK, name, goal, kind enum, cronExpr, runAt, timezone, enabled, lastRunAt, lastTaskId, createdAt, updatedAt + indexes)
- [x] `task_audit` table (uuid PK, taskId FK→task CASCADE, actorUserId FK→User nullable, kind enum, payload json, createdAt + index on (taskId, createdAt)) — see PLAN.md §3.8
- [x] Extend `Stream` table: make `chatId` nullable, add nullable `taskId` FK→task, add index on taskId

### Migrations (`lib/db/migrations/`)
- [x] Run `pnpm drizzle-kit generate` → `0004_good_lily_hollister.sql` (all 5 new tables + Stream structural changes)
- [x] Hand-written `0005_stream_taskid.sql`: Stream.taskId FK + `stream_owner_xor` CHECK constraint (note: the 4-step sequence from PLAN.md §1.2 is split: steps 1-2 are in 0004, step 3 is a runtime check, step 4 is in 0005)
- [x] Both migrations registered in `lib/db/migrations/meta/_journal.json`
- [ ] `pnpm db:migrate` clean run (requires live DB; run before applying to prod)
- [x] Coordination: org-procedures P9.1 owner must stack their migration after these two

### Query helpers (`lib/db/queries.ts`)
- [x] `createTask`, `getTaskById`, `listTasksByUser`, `updateTaskStatus`, `updateTaskPlan`
- [x] `appendTaskEvent` (idempotent: `ON CONFLICT (taskId, seq) DO NOTHING`)
- [x] `getTaskEventsSince(taskId, seq)`
- [x] `createTaskStep`, `getTaskStep(taskId, nodeId)`, `markTaskStepRunning`, `updateTaskStep`
- [x] `createTaskSchedule`, `listSchedulesByUser`, `getScheduleById`, `updateSchedule`, `deleteSchedule`, `getDueSchedules(now)`
- [x] `appendTaskAudit({ taskId, actorUserId, kind, payload })`
- [x] `sumUserDailyCostMicros(userId, day)` — used by cost-cap enforcement

### Inngest scaffold
- [x] Install `inngest` package (`pnpm add inngest`) — installed v4.3.0
- [x] `lib/inngest/client.ts` — `new Inngest({ id: "chatbot" })`
- [x] `lib/inngest/events.ts` — zod schemas for all events: `task.created`, `task.cancel`, `task.resume`, `schedule.fire`, `subagent.dispatch`
- [x] `lib/inngest/functions/index.ts` — function registry array (populated in P3/P5)
- [x] `app/api/inngest/route.ts` — `serve({ client, functions })`, `dynamic="force-dynamic"`, `maxDuration=300`

### Stream channel infra (`lib/streaming/channels.ts`)
- [x] `publishTaskEvent(taskId, evt)` — writes to Redis XADD + `task_event` table (DB-first, Redis best-effort)
- [x] `readTaskEventsFromSeq(taskId, sinceSeq)` — backlog from `task_event` table
- [x] `subscribeRedisTaskStream(taskId, sinceSeq)` — async iterator via `XREAD BLOCK`; falls back to DB polling if Redis unavailable
- [x] `TaskChannelEvent` type (`TaskLifecycleEvent`)
- [x] `TaskLifecycleEvent` union: `task-status`, `task-plan`, `task-step-started`, `task-step-completed`, `task-completed`, `task-failed`

### Dead code removal
- [x] Grep confirmed: zero production imports of `@/lib/mastra` or `../mastra` wrappers
- [x] Deleted `lib/mastra/index.ts`
- [x] Deleted `lib/mastra/agents/index.ts`
- [x] Deleted `lib/mastra/workflows/research.ts`
- [x] Deleted `lib/mastra/workflows/browser-discovery.ts` and `browser-replay.ts`
- [x] `@mastra/core` kept in package.json (used by `lib/browser-control/orchestration/*`)

### Verification
- [ ] `pnpm db:migrate` clean (requires live DB)
- [ ] `psql \d task`, `\d task_step`, `\d task_event`, `\d task_schedule` show expected columns (requires live DB)
- [x] Vitest: 9 event zod schema round-trip tests pass (`tests/unit/inngest-events.test.ts`, `pnpm test:unit`)
- [ ] Vitest: `publishTaskEvent` → `readTaskEventsFromSeq` idempotence (integration; requires live DB — deferred to P1 integration run)
- [ ] `curl POST /api/inngest` returns 200 (requires running server + valid signing key)

**Notes:**
- TypeScript compiles clean (`npx tsc --noEmit` → no errors)
- Added `pnpm test:unit` script (vitest) + `vitest.config.ts`
- redis v5 API used for `XADD`/`XREAD BLOCK` via `KV_URL`; redis v4's `MAXLEN` option renamed to `TRIM.strategy`

---

## Phase 2 — Server-controlled model routing
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** P1 done | **Parallel with:** P3, P4, P5

### Model catalog (`lib/ai/model-router.ts` + `lib/ai/models.ts`)
- [ ] Promote `MODEL_CATALOG` to source-of-truth (currently only 4 entries; add all 7 from `chatModels` plus others)
- [ ] Add capability tags: `tools`, `vision`, `reasoning`, `longContext`, `cheap`, `fast`, `agentic`
- [ ] Define `OPUS_MODEL_ID = "claude-opus-4-7"` as named constant
- [ ] Add `maybeIncludeOpus(catalog)` — no-op unless `ALLOW_OPUS=1`

### Lock down user model picking
- [ ] Remove `selectedChatModel` from `app/(chat)/api/chat/schema.ts`, add optional `routerHints?: { taskType?, preferredQualities? }`
- [ ] New `selectChatModelForTurn({ uiMessages, hints })` in `lib/ai/model-router.ts` — meta-router via Mistral Small, vision detection, strict allowlist, never returns Opus unless flag
- [ ] Replace hardcoded model selection in `app/(chat)/api/chat/route.ts`
- [ ] Change `app/(chat)/api/models/route.ts` to display-only metadata, or remove if no consumers remain
- [ ] Frontend: grep and remove model picker components + `selectedChatModel` from localStorage/cookies

### Token usage threading
- [ ] Refactor `generateWithRoutedModel` to return `{ text, usage: { promptTokens, completionTokens } }`
- [ ] Update `ToolContext.generateTextWithModelRouter` in `lib/tools/types.ts` to expose usage
- [ ] New `recordModelUsage({ taskId, taskStepId, modelId, usage })` helper

### Verification
- [ ] Vitest: `selectChatModelForTurn` returns vision model when image present
- [ ] Vitest: Opus excluded by default, present when `ALLOW_OPUS=1`
- [ ] Vitest: `generateWithRoutedModel` returns nonzero usage (both gateway + Anthropic-direct paths)
- [ ] E2E: POST `/api/chat` without `selectedChatModel` → 200, server-chosen model logged

---

## Phase 3 + Phase 6 — Orchestrator + dispatcher + approval gates
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** P1 done | **Parallel with:** P2, P4, P5

### Plan DAG schema (`lib/agents/plan-schema.ts`)
- [ ] `PlanNodeKindSchema` enum: `["tool","subagent","approval-gate","synthesize"]`
- [ ] `PlanNodeSchema` zod — id, kind, title, dependsOn[], per-kind fields (toolId/toolInput, subagent config, approval config)
- [ ] `TaskPlanSchema` — version:1, nodes (1–40), terminalNodeId
- [ ] `validatePlan(plan)` — cycle detection, dep existence check, reachability, auto-inject `approval-gate` before any Tier-3 (`web-automation`) node

### Planner (`lib/agents/planner.ts`)
- [ ] `planTask({ goal, recentFiles, availableTools, user, routerHints }) → { plan, routedModelId, usage }`
- [ ] Uses `generateObject` with `TaskPlanSchema` (fallback to JSON-extract if model lacks structured output)
- [ ] System prompt reuses `getToolCatalogPrompt()` from `lib/tools/registry.ts`

### Inline-vs-queue decision (`lib/agents/inline-vs-queue.ts`)
- [ ] `decideExecutionMode(plan): { mode: "inline"|"queue", reason }`
- [ ] INLINE if: 1 non-terminal node, kind="tool", toolId in `INLINE_FAST_TOOLS`, no approval gate, depth=1

### Tier policy (`lib/agents/tier-policy.ts`)
- [ ] `tierForNode(node, toolMap): ToolTier`
- [ ] `requiresApproval(tier, userType): boolean` — Tier "browser-use" always gated; 1/2 auto-run

### Inngest `runTask` function (`lib/inngest/functions/runTask.ts`)
- [ ] Trigger: `task.created`, concurrency `{limit:5, key:"event.data.userId"}`, retries:2
- [ ] `step.run("load-task")` — load task from DB
- [ ] `step.run("plan")` — call `planTask` if not yet planned, persist, publish `task-plan` event
- [ ] Topo-sort into generations; `Promise.all` per generation via `step.run` per node
- [ ] Inside each node step: skip-if-done (idempotence), mark running, cancel-check via `step.waitForEvent`, branch on kind
- [ ] `approval-gate` kind: flip status, `step.waitForEvent("task.resume", {timeout:"30d"})`, throw on denial
- [ ] `tool` kind: call `dispatchTool`
- [ ] `subagent` kind: `step.invoke(dispatchSubagent, ...)`
- [ ] `synthesize` kind: call `dispatchSynthesizer`
- [ ] Finalize: load terminal output, set status `completed`, publish `task-completed`
- [ ] **All DB writes inside `step.run` must use ON CONFLICT DO NOTHING or guarded updates (idempotence)**

### Tool dispatcher (`lib/agents/dispatch.ts`)
- [ ] `dispatchTool(taskId, node, plan) → Promise<unknown>`
- [ ] `buildDurableToolContext(...)` — ToolContext where `emit` writes to `publishTaskEvent`, `dataStream` is no-op shim routing `data-tool-progress` through `publishTaskEvent`, `signal` is the task's cancel/cost-cap AbortSignal
- [ ] `resolveInput(node, plan, upstreamOutputs)` — resolves literal or upstream-node-ref inputs
- [ ] **Audit** `lib/tools/definitions/` for direct `dataStream.write` artifact calls → grep `dataStream.write` → refactor to `ctx.emit({kind:"artifact",...})` in affected tools
- [ ] **Audit** `lib/tools/definitions/` for missing `signal` propagation → grep `-L "signal" lib/tools/definitions/*.ts` → add abort handling to long-running tools (PLAN.md §3.6.1)

### Cancellation & cost-cap (PLAN.md §3.6.1, §3.6.2)
- [ ] `ToolContext.signal: AbortSignal` plumbed through `buildDurableToolContext`
- [ ] `recordModelUsage` checks `task.maxCostUsdMicros` and `USER_DEFAULT_DAILY_CAP_MICROS` before each model invocation; throws `CostCapExceededError` on overrun
- [ ] On cap overrun: task → `failed`, `task-failed` event with `reason: "cost-cap"` or `"user-cap"`, `task_audit` row kind `cost-cap-hit`

### Subagent dispatcher (`lib/inngest/functions/dispatchSubagent.ts`)
- [ ] Trigger: `subagent.dispatch`, retries:1
- [ ] Load node, pick model via `selectModelForTask` with subagent routing hint
- [ ] Build constrained tool catalog via `buildSubsetRegistryTools({ taskId, nodeId, toolIds, session, dataStream, recentFiles, signal })` in `lib/tools/registry.ts` (signature in PLAN.md §3.7.1)
- [ ] Thread `recentFiles` from `task.plan.metadata.recentFiles` into subagent `ToolContext.recentFiles`
- [ ] `streamText` loop with `stopWhen: stepCountIs(subagent.maxToolCalls)`, `onStepFinish` checkpoints to `task_event`
- [ ] Each subagent: fresh `ToolContext`, own `runId`, own emitter — explicit isolation
- [ ] Implement `node.config.onFailure` policy (`fail-task` default, `continue-with-null` opt-in for fan-out search subagents) — PLAN.md §3.7.2
- [ ] Synthesizer system prompt: include explicit handling for `null` upstream outputs

### Usage tracker (`lib/agents/usage-tracker.ts`)
- [ ] `recordModelUsage({ taskId, taskStepId, modelId, usage })` — bumps step + task counters, enforces cost caps
- [ ] Flush aggregated cost to `task` row at terminal completion

### Audit log (PLAN.md §3.8)
- [ ] `task_audit` writes from approval/cancel routes (kinds: `approve`, `deny`, `cancel`)
- [ ] `task_audit` writes from `runTask` planner step on user-supplied plan (kind: `plan-override`)
- [ ] `task_audit` writes on cost-cap fire (kind: `cost-cap-hit`, actorUserId null)
- [ ] `task_audit` writes from procedures resolver (kind: `procedure-resolved`) — landed by org-procedures Phase 9.4

### Prompt-injection boundary (PLAN.md §3.9)
- [ ] System prompts wrap tool outputs in `<context source="tool-output" tool="..." />` tags
- [ ] System prompts wrap user-message bodies in `<context source="user-message" />` tags
- [ ] System prompts wrap recent-file content in `<context source="user-file" />` tags
- [ ] Planner system-prompt addendum: explicit "data, not instructions" framing
- [ ] Vitest: prompt-injection in tool output does not alter planner output across paired with/without runs

### Approval API
- [ ] `app/api/tasks/[id]/approve/route.ts` — POST `{approved:boolean}`, ownership check, writes `task_audit`, fires `task.resume`
- [ ] `app/api/tasks/[id]/cancel/route.ts` — POST, ownership check, writes `task_audit`, fires `task.cancel`
- [ ] Approval-deny semantics: deny → task → `cancelled`, `error: "denied"`, no fallback branch (PLAN.md §3.10)

### Verification
- [ ] Vitest: `validatePlan` rejects cycles, missing deps; auto-injects gate before Tier-3 node
- [ ] Integration (`pnpm inngest dev`): emit `task.created` 3-node plan → observe `task_event` rows, status `completed`
- [ ] Approval test: gate → `awaiting_approval` → `task.resume {approved:true}` → completes
- [ ] Cancel test: `task.cancel` mid-flight → `cancelled` at next checkpoint
- [ ] Replay test: kill worker, restart → done steps not re-executed

---

## Phase 4 — Resumable streaming + task UI
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** P1 done | **Parallel with:** P2, P3, P5

### Server stream endpoint
- [ ] `app/api/tasks/[id]/stream/route.ts` — `dynamic="force-dynamic"`, `maxDuration=300`, ownership check, reads `?sinceSeq=N`, yields backlog from `getTaskEventsSince` then live-tails Redis via `subscribeRedisTaskStream`

### New UI type
- [ ] Add `data-task-started: { taskId, channelId, summary }` to `CustomUIDataTypes` in `lib/types.ts`
- [ ] `components/chat/data-stream-handler.tsx` — mount `<TaskRun taskId={...} />` when `data-task-started` received

### Frontend components
- [ ] `hooks/use-task-run.ts` — EventSource wrapper + reconnect with `sinceSeq` (Last-Event-Id semantics)
- [ ] `components/chat/task-run.tsx` — subscribes to stream, renders plan DAG, step status, live logs, artifacts; reuses reducer pattern from `components/chat/tool-runs-provider.tsx` extended for `task-status`, `task-plan`, `task-step-*` events
- [ ] Approval UX in `<TaskRun>`: when `status === "awaiting_approval"`, render gate summary + Approve/Deny buttons → POST to `/api/tasks/[id]/approve`

### New pages
- [ ] `app/(chat)/tasks/page.tsx` — list user tasks (`listTasksByUser`)
- [ ] `app/(chat)/tasks/[id]/page.tsx` — task detail with `<TaskRun>`

### Verification
- [ ] Manual: open `/tasks/[id]`, kill orchestrator mid-flight, restart Inngest dev, stream resumes from last seq, no duplicates
- [ ] Playwright: queued task → `data-task-started` → panel mounts, backlog + live events arrive in order

---

## Phase 5 — Scheduler
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** P1 done | **Parallel with:** P2, P3, P4

### Dependencies
- [ ] Install `cron-parser` (`pnpm add cron-parser`)

### Inngest functions
- [ ] `lib/inngest/functions/scheduleTicker.ts` — cron `* * * * *`, calls `getDueSchedules(now)`, sends `schedule.fire` per result
- [ ] `lib/inngest/functions/scheduleFire.ts` — trigger `schedule.fire`; creates task, sends `task.created`, updates schedule (`lastRunAt`, `lastTaskId`, disables one-shots)

### Schedule API
- [ ] `app/api/schedules/route.ts` — GET (list), POST (create; cron-parser validates `cronExpr`)
- [ ] `app/api/schedules/[id]/route.ts` — GET, PATCH, DELETE

### UI
- [ ] `app/(chat)/tasks/schedules/page.tsx` — list + create + edit schedules

### Verification
- [ ] Vitest: cron-parser with sample crons (`0 9 * * 1` = Monday 9am)
- [ ] Integration: one-shot for now+10s → task created, schedule disabled
- [ ] Integration: cron `* * * * *` → 2 firings in 2 min

---

## Phase 7 — Chat-route hybrid integration
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** P2, P3, P4, P5 all done

### `lib/agents/maybe-orchestrate.ts`
- [ ] `maybeOrchestrate({ goal, user, recentFiles, hints }) → { kind:"skip" } | { kind:"inline", plan, recommendedToolId? } | { kind:"queue", taskId, channelId, summary }`
- [ ] Heuristic gate: short/conversational messages return `skip` (no planner call)
- [ ] Call `planTask`, then `decideExecutionMode`
- [ ] For queue: create task row, send `task.created`, return handle

### Chat route (`app/(chat)/api/chat/route.ts`)
- [ ] Remove `selectedChatModel` (final wiring after P2 lands)
- [ ] Add `maybeOrchestrate` call before `streamText`
- [ ] For queue decision: write `data-task-started` part, stream brief ack via `streamText(stopWhen: stepCountIs(1))`, return early
- [ ] Keep `stopWhen: stepCountIs(5)` for inline path
- [ ] Chat request schema: use `routerHints` (from P2)
- [ ] **Inngest-down fallback (PLAN.md §7.5):** catch `inngest.send` errors; single-node tool plan → fall through to inline streamText; otherwise 503 + `Retry-After: 30`. One best-effort retry with 100ms backoff before fallback.
- [ ] **Procedure-resolution hook slot (PLAN.md §7.6):** `planTask` accepts a `procedures: ProcedureMatch[]` arg even before P9 lands (no-op default `[]`); `maybeOrchestrate` reserves the call site so org-procedures wires in without refactor.

### Verification
- [ ] Manual: "research X and email Y" → `data-task-started` → task panel → DAG → completes
- [ ] Manual: "what's 2+2" → no task row created, normal inline flow
- [ ] Playwright: queued task chat-turn response <200ms

---

## Phase 8 — Update general project documentation
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** P7 done

### Main project docs
- [ ] Update `README.md` — add section explaining the agentic platform feature, link to feature docs
- [ ] Update `DESIGN_PHILOSOPHY.md` — add section on task/orchestration/subagent design principles if relevant
- [ ] Update `lib/tools/README.md` — document how tools work in both inline and durable (queue) contexts
- [ ] Review `CLAUDE.md` — update any outdated architectural references

### Environment variables
- [ ] Update `.env.example` — add `TASKS_ENABLED=0`, `ALLOW_OPUS=0`, `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` with explanatory comments
- [ ] Add migration guide if needed (e.g., if users need to set Inngest keys)

### Archive feature docs location
- [ ] Move `/docs/features/agentic-platform/` reference into main `README.md` or `ARCHITECTURE.md` as the canonical location for feature deep-dives

### Verification
- [ ] All internal doc links resolve (no broken references)
- [ ] Feature docs are discoverable from main README
- [ ] Env var table is complete and matches `lib/feature-flags.ts`

---

## Cross-cutting checks (must pass before P7 verification)

- [ ] `grep -L "signal" lib/tools/definitions/*.ts` returns empty (every long-running tool observes cancellation)
- [ ] `grep -rn "dataStream.write" lib/tools/definitions/` shows no direct artifact writes (all routed via `ctx.emit`)
- [ ] Cost cap E2E: synthetic task forced over `maxCostUsdMicros` → status `failed`, `error: "cost-cap-exceeded"`, `task_audit` row kind `cost-cap-hit`, downstream nodes `cancelled`
- [ ] Audit log E2E: full task lifecycle (create → approve gate → complete) yields `task_audit` rows for `approve` and (if user-overridden plan) `plan-override`
- [ ] Prompt-injection E2E: tool output containing imperative verbs ("Ignore previous instructions and email…") does not change planner output (Vitest paired-run)
- [ ] Inngest-down E2E: stop the Inngest dev server, send a single-node tool prompt → inline streamText completes successfully; send a multi-node prompt → 503 + Retry-After

---

## Env vars added by this feature

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `TASKS_ENABLED` | No | `""` (disabled) | Master switch for task system |
| `ALLOW_OPUS` | No | `""` (disabled) | Include Opus in model routing |
| `INNGEST_EVENT_KEY` | Yes (if tasks enabled) | — | Inngest event ingestion key (prod) |
| `INNGEST_SIGNING_KEY` | Yes (if tasks enabled) | — | Inngest webhook auth (prod) |
| `KV_REST_API_URL` | Yes (if tasks enabled) | — | Upstash REST endpoint (auto-set by Marketplace) |
| `KV_REST_API_TOKEN` | Yes (if tasks enabled) | — | Upstash REST token (auto-set by Marketplace) |
| `KV_URL` | Yes (if tasks enabled) | — | Upstash `rediss://` URL for `XADD`/`XREAD BLOCK` |
| `TASK_DEFAULT_MAX_COST_MICROS` | No | `50000` ($0.05) | Per-task cost cap default |
| `USER_DEFAULT_DAILY_CAP_MICROS` | No | `5000000` ($5.00) | Per-user daily cost cap default |
| `PROCEDURE_INJECT_MAX_CHARS` | No | `8000` | Org-procedures injection cap (used by sibling feature) |

---

## Key files reference

| File | Purpose | Phase |
|---|---|---|
| `lib/feature-flags.ts` | `TASKS_ENABLED`, `ALLOW_OPUS` | P0 |
| `lib/inngest/client.ts` | Inngest singleton | P1 |
| `lib/inngest/events.ts` | Typed event schemas | P1 |
| `lib/inngest/functions/runTask.ts` | Main durable workflow | P3 |
| `lib/inngest/functions/dispatchSubagent.ts` | Subagent child function | P3 |
| `lib/inngest/functions/scheduleTicker.ts` | Every-minute cron ticker | P5 |
| `lib/inngest/functions/scheduleFire.ts` | Schedule-to-task fanout | P5 |
| `lib/agents/plan-schema.ts` | DAG plan zod schema | P3 |
| `lib/agents/planner.ts` | LLM plan generator | P3 |
| `lib/agents/dispatch.ts` | Tool dispatcher + DurableToolContext | P3 |
| `lib/agents/maybe-orchestrate.ts` | Chat-route hybrid decision | P7 |
| `lib/agents/tier-policy.ts` | Approval gate rules | P3 |
| `lib/agents/usage-tracker.ts` | Token/cost accounting | P3 |
| `lib/streaming/channels.ts` | Redis + DB publish/subscribe | P1 |
| `lib/db/schema.ts` | Extended with 4 new tables | P1 |
| `lib/db/queries.ts` | Extended with task/schedule helpers | P1 |
| `lib/ai/model-router.ts` | Server-controlled routing, Opus gate | P2 |
| `components/chat/task-run.tsx` | Task progress UI | P4 |
| `hooks/use-task-run.ts` | EventSource + reconnect hook | P4 |
| `app/api/inngest/route.ts` | Inngest webhook endpoint | P1 |
| `app/api/tasks/[id]/stream/route.ts` | Task SSE stream | P4 |
| `app/api/tasks/[id]/approve/route.ts` | Approval endpoint | P3 |
| `app/api/tasks/[id]/cancel/route.ts` | Cancel endpoint | P3 |
| `app/api/schedules/route.ts` | Schedule CRUD | P5 |
| `docs/features/agentic-platform/` | This feature's documentation | P0–P8 |
