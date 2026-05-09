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
**Owner:** claude | **Status:** ✅ Complete (pending user E2E) | **Depends on:** P1 done | **Parallel with:** P3, P4, P5

### Model catalog (`lib/ai/model-router.ts`)
- [x] Promoted `MODEL_CATALOG` to source-of-truth — 8 entries (all 7 chatModels ids + Sonnet 4.6)
- [x] Capability tags on every entry: `tools`, `vision`, `reasoning`, `longContext`, `cheap`, `fast`, `agentic`
- [x] `OPUS_MODEL_ID = "claude-opus-4-7"` exported constant
- [x] `maybeIncludeOpus(catalog)` reads `ALLOW_OPUS` at call-time (not module-load)

### Lock down user model picking
- [x] `selectedChatModel` removed from `app/(chat)/api/chat/schema.ts`; optional `routerHints` added
- [x] `selectChatModelForTurn({ uiMessages, hints })` in `lib/ai/model-router.ts` — vision short-circuit, meta-router, strict allowlist, Opus gated
- [x] Meta-router model id reads from `META_ROUTER_MODEL_ID` env (falls back to `MODEL_ROUTER_MODEL_ID` then `mistral/mistral-small`) — swap to Gemini 2.5 Flash without code changes
- [x] `app/(chat)/api/chat/route.ts` calls `selectChatModelForTurn`; emits `data-model-used` UI part for the read-only badge
- [x] **Live active-model badge:** registry emits `data-model-used` whenever a tool's `selectModelForTask` / `generateTextWithModelRouter` resolves a model, then re-emits the chat model in `finally` when the tool's `execute` returns — the UI badge tracks which model is actually generating tokens at any given moment (chat → tool → chat → next tool, etc.)
- [x] Deleted `app/(chat)/api/models/route.ts` (zero consumers post-cleanup)
- [x] Deleted `components/ai-elements/model-selector.tsx` (zero consumers)
- [x] Removed `currentModelId`/`setCurrentModelId` from `useActiveChat`; replaced with read-only `lastModelUsed`
- [x] Removed `chat-model` cookie reader, `setCookie("chat-model", ...)`, `saveChatModelAsCookie` server action
- [x] Removed `<ModelSelectorCompact>` from `multimodal-input.tsx`; added `<ModelUsedBadge>` driven by `data-model-used`
- [x] Removed `/model` slash command handler (now toasts an info message); slash registry entry removed
- [x] `AttachmentsButton` simplified — server handles vision routing, paperclip is always available when idle

### Token usage threading
- [x] `generateWithRoutedModel` returns `{ text, usage: { promptTokens, completionTokens } }`
  - Gateway path: parses `result.usage` (handles both `inputTokens`/`outputTokens` and `promptTokens`/`completionTokens` shapes)
  - Anthropic-direct path: parses `usage.input_tokens` / `usage.output_tokens`
- [x] `ToolContext.generateTextWithModelRouter` exposes `usage`; existing tool callers (summarize, research, file-exposure) unchanged
- [x] Direct callers of `generateWithRoutedModel` (`code-execution/planner.ts`, `spreadsheet-analysis/planner.ts`) updated to destructure `text`
- [x] `recordModelUsage({ taskId, taskStepId, modelId, usage })` in `lib/agents/usage-tracker.ts` — DB-write only; pricing snapshot for cost estimation
- [x] `bumpTaskUsage` and `bumpTaskStepUsage` query helpers added (atomic SQL `column = column + n`)

### Verification (mine — automated)
- [x] Vitest: catalog includes all chatModels ids + Sonnet (`tests/unit/model-catalog.test.ts`)
- [x] Vitest: every catalog entry has all 7 capability flags as booleans
- [x] Vitest: Opus absent by default, present when `ALLOW_OPUS=1`
- [x] Vitest: `selectChatModelForTurn` returns vision model when image part present (and skips meta-router)
- [x] Vitest: `selectChatModelForTurn` never returns Opus unless `ALLOW_OPUS=1`
- [x] Vitest: `selectChatModelForTurn` falls back deterministically when meta-router throws
- [x] Vitest: `META_ROUTER_MODEL_ID` env override drives `getLanguageModel` call
- [x] Vitest: `generateWithRoutedModel` returns usage for gateway path (mocked `generateText`)
- [x] Vitest: `generateWithRoutedModel` returns usage for Anthropic path (mocked `fetch`)
- [x] Vitest: `recordModelUsage` bumps task + step counters; no-op without taskId; task-only when stepId missing
- [x] Vitest: chat schema accepts payload without `selectedChatModel`, accepts `routerHints`, rejects malformed `routerHints`, strips legacy `selectedChatModel`
- [x] Vitest: registry emits a `data-model-used` event for the tool's picked model and restores the chat model after `execute` returns (`tests/unit/registry-active-model.test.ts`)
- [x] `npx tsc --noEmit` clean
- [x] `pnpm test:unit` — 30/30 passing (was 9 from P1; +21 new)
- [x] `next build` clean (after dropping legacy `dynamic = "force-dynamic"` from `app/api/inngest/route.ts` + `app/api/cron/browser-workflow-cleanup/route.ts` — both rejected under Next 16 `cacheComponents`; route handlers default to uncached)
- [x] Grep guards: zero hits for `selectedChatModel`, `currentModelId`, `setCurrentModelId`, `saveChatModelAsCookie`, `chat-model` cookie, `ModelSelectorCompact`, `/api/models` import outside the deleted file

### Verification (user — manual)
- [ ] Smoke chat (text only) — server picks a model, response streams; server log shows `[MODEL_ROUTER] selecting chat model` + `selected chat model`
- [ ] Vision path — upload PNG/JPEG, ask about it; server log shows `[MODEL_ROUTER] vision short-circuit`; chosen id is vision-capable
- [ ] No model picker visible in input footer; `<ModelUsedBadge>` appears with the model name once a response begins
- [ ] Active-model transparency: trigger summarize or research mid-conversation and watch the badge flip to the tool's picked model (e.g. Mistral Small) while the tool runs, then back to the chat model when control resumes
- [ ] DevTools cookies: no `chat-model` cookie set on new chats; existing legacy cookie is harmlessly ignored
- [ ] Tools still work: trigger summarize and research; both complete; logs show `[MODEL_ROUTER] selecting model` (tool-internal selection)
- [ ] `ALLOW_OPUS=1` smoke — restart with env, ask a hard reasoning question; eventually `claude-opus-4-7` appears in router logs
- [ ] `META_ROUTER_MODEL_ID=google/gemini-2.5-flash` smoke — restart with env, observe meta-router calls hit Gemini (no code changes required)
- [ ] Playwright update — `tests/pages/chat.ts` references `[data-testid='model-selector']`, which is gone. Either delete those page-object methods or replace with a no-op now that selection is server-controlled

### Notes / handoff to P3
- `lib/agents/usage-tracker.ts` ships P2 scope only — incremental DB writes. P3 owner extends it with cost-cap enforcement; the file has an explicit "P3 OWNER HANDOFF" comment block listing every step (read cap → throw on overrun → audit row → P3 spec link). Do not enforce caps based on the embedded pricing table without first wiring a periodic refresh against the gateway's pricing API.
- The catalog's `capabilities` field is now the canonical capability source for runtime decisions; `lib/ai/models.ts:FALLBACK_MODEL_CAPABILITIES` is still used by the (no-op-since-`/api/models`-deleted) capability fetch helpers. Safe to leave for now; consider deleting in P8 cleanup.
- The dropped `dynamic = "force-dynamic"` exports from P1's `/api/inngest` route and the cron route are non-functional regressions — Next 16 `cacheComponents` already keeps these uncached. Verified via `next build`.

---

## Phase 3 + Phase 6 — Orchestrator + dispatcher + approval gates
**Owner:** claude | **Status:** ✅ Complete (pending user E2E — see [HUMAN_TESTS_P3.md](HUMAN_TESTS_P3.md)) | **Depends on:** P1 done

### Plan DAG schema (`lib/agents/plan-schema.ts`)
- [x] `PlanNodeKindSchema` enum: `["tool","subagent","approval-gate","synthesize"]`
- [x] `PlanNodeSchema` zod — id, kind, title, dependsOn[], per-kind fields (toolId/toolInput, subagent config, approval config)
- [x] `TaskPlanSchema` — version:1, nodes (1–40), terminalNodeId
- [x] `validatePlan(plan)` — cycle detection, dep existence check, reachability, auto-inject `approval-gate` before any Tier-3 (`web-automation`) node
- [x] `toGenerations(plan)` — topo-sort plan into parallel-safe generations

### Planner (`lib/agents/planner.ts`)
- [x] `planTask({ goal, recentFiles, user, routerHints, procedures }) → { plan, routedModelId, usage }`
- [x] Uses `generateObject` with `TaskPlanSchema` (fallback to JSON-extract via `extractJsonObject`)
- [x] System prompt reuses `getToolCatalogPrompt()` from `lib/tools/registry.ts` and lists the curated subagent role library
- [x] Curated `SUBAGENT_ROLES` enum: `researcher`, `writer`, `code-reviewer`, `data-analyst`, `web-operator`, `synthesizer` (in `plan-schema.ts`); base prompts in `subagent-roles.ts`
- [x] `procedures` argument reserved for org-procedures sibling feature (no-op default)

### Inline-vs-queue decision (`lib/agents/inline-vs-queue.ts`)
- [x] `decideExecutionMode(plan): { mode: "inline"|"queue", reason }`
- [x] INLINE if: single fast-tool terminal, OR fast-tool + terminal-synth depending only on it; no gate; no upstream deps

### Tier policy (`lib/agents/tier-policy.ts`)
- [x] `tierForNode(node, toolMap): ToolTier`
- [x] `requiresApproval(tier): boolean` — `browser-use` gated; `hand-authored`/`cached` auto-run

### Inngest `runTask` function (`lib/inngest/functions/runTask.ts`)
- [x] Trigger: `task.created`, concurrency `{limit:5, key:"event.data.userId"}`, retries:2
- [x] `step.run("load-task")` — load task from DB
- [x] `step.run("plan")` — call `planTask` if not yet planned, persist, publish `task-plan` event
- [x] Topo-sort into generations; `Promise.all` per generation via `step.run` per node
- [x] Inside each node step: skip-if-done (replay safety), mark running, cancel-check via `step.waitForEvent`, branch on kind
- [x] `approval-gate` kind: flip status to `awaiting_approval`, `step.waitForEvent("task.resume", {timeout:"30d"})`, throws `ApprovalDeniedError` on denial
- [x] `tool` kind: call `dispatchTool`
- [x] `subagent` kind: nested `runSubagentInline` (separate `dispatchSubagent` Inngest fn registered for future `step.invoke`)
- [x] `synthesize` kind: nested `runSynthesizerInline`
- [x] Finalize: load terminal output, set status `completed`, publish `task-completed`
- [x] **All DB writes inside `step.run` are guarded** — `createTaskStep` uses `onConflictDoNothing`; `appendTaskEvent` uses `ON CONFLICT (taskId, seq) DO NOTHING`; `markTaskStepRunning`/`updateTaskStep` are guarded updates

### Tool dispatcher (`lib/agents/dispatch.ts`)
- [x] `dispatchTool(...)` → `Promise<unknown>`
- [x] `buildDurableToolContext(...)` — `emit` writes to `publishTaskEvent`; `dataStream` shim routes `data-tool-progress` through `publishTaskEvent` (other writes dropped); `signal` plumbed
- [x] `resolveInput(node, upstreamOutputs)` — resolves literal + nested `$ref` upstream-node-ref inputs (throws on unresolvable ref)
- [x] **Audit** `dataStream.write` in `lib/tools/definitions/` — grep clean (zero hits); contract documented in dispatcher comment
- [x] **Audit** `signal` propagation — `ToolContext.signal` added; threaded into `spreadsheet-analysis` fetch (other tools have no direct fetch/sandbox boundary; signal is available for them via `ctx.signal` for follow-up integration)

### Cancellation & cost-cap (PLAN.md §3.6.1, §3.6.2)
- [x] `ToolContext.signal: AbortSignal` plumbed through `buildDurableToolContext`
- [x] `recordModelUsage` checks `task.maxCostUsdMicros` and `USER_DEFAULT_DAILY_CAP_MICROS` before each bump; throws `CostCapExceededError` on overrun (no overage written)
- [x] `assertCostCapNotExceeded` exported for pre-flight checks
- [x] On cap overrun: `runTask` catches → task → `failed`, `task-failed` event with `reason: "cost-cap"` or `"user-cap"`, `task_audit` row kind `cost-cap-hit` (written from `safeAuditCostCapHit`)

### Subagent dispatcher (`lib/inngest/functions/dispatchSubagent.ts`)
- [x] Inngest function registered (trigger: `subagent.dispatch`, retries:1) — reserved for future `step.invoke`; runTask currently dispatches inline within its own step boundaries
- [x] `runSubagentInline` picks model via `selectModelForTask` with role default + per-node routing hint override
- [x] `buildSubsetRegistryTools({ taskId, nodeId, toolIds, session, dataStream, recentFiles, signal })` in `lib/tools/registry.ts` — strict allowlist; throws on unknown tool id
- [x] `recentFiles` threaded from `task.plan.metadata.recentFiles` into subagent `ToolContext.recentFiles`
- [x] `streamText` loop with `stopWhen: stepCountIs(subagent.maxToolCalls)`, `onStepFinish` checkpoints + records usage
- [x] Each subagent: fresh `ToolContext`, own `runId`, own emitter
- [x] `node.onFailure` policy (`fail-task` default, `continue-with-null` opt-in) implemented in `runTask.executeNode` catch
- [x] Synthesizer system prompt explicitly handles `null` upstream outputs (see `buildSubagentSystemPrompt` in `lib/agents/subagent-roles.ts`)

### Usage tracker (`lib/agents/usage-tracker.ts`)
- [x] `recordModelUsage({ taskId, taskStepId, modelId, usage })` — bumps step + task counters, enforces cost caps with pre-flight check (no partial overage)
- [x] `assertCostCapNotExceeded` available for callers needing the check without a bump
- [x] `CostCapExceededError` re-exported

### Audit log (PLAN.md §3.8)
- [x] `task_audit` writes from approve route (kinds: `approve`, `deny`)
- [x] `task_audit` writes from cancel route (kind: `cancel`)
- [x] `task_audit` writes on cost-cap fire (kind: `cost-cap-hit`, actorUserId null)
- [ ] `task_audit` write for `plan-override` (kind: `plan-override`) — deferred until P7 chat-route lets users supply a pre-baked plan; harmless gap until then
- [ ] `task_audit` writes from procedures resolver (kind: `procedure-resolved`) — landed by org-procedures Phase 9.4

### Prompt-injection boundary (PLAN.md §3.9)
- [x] `wrapContext({kind:"tool-output", toolId})` helper in `lib/agents/prompt-boundary.ts`
- [x] `wrapContext({kind:"user-message"})` helper
- [x] `wrapContext({kind:"user-file", filename, mediaType})` helper (recent files inserted via planner)
- [x] `wrapContext({kind:"org-procedures", trusted:true})` helper for the sibling feature
- [x] Planner system-prompt addendum: `PROMPT_INJECTION_SYSTEM_NOTE` (data, not instructions framing)
- [x] Subagent system prompt also embeds the note + tag-wraps every upstream output
- [x] Closing-tag scrubbing: `</context>` / `</org-procedures>` in untrusted content is neutralized so attackers can't break out of the wrapping tag
- [x] Vitest: prompt-boundary scrubbing + planner system-prompt contains the note + user-message wrap

### Approval API
- [x] `app/api/tasks/[id]/approve/route.ts` — POST `{approved:boolean}`, ownership check, writes `task_audit` (`approve`/`deny`), fires `task.resume`
- [x] `app/api/tasks/[id]/cancel/route.ts` — POST, ownership check, writes `task_audit` (`cancel`), fires `task.cancel`
- [x] Approval-deny semantics: deny → `runTask` throws `ApprovalDeniedError` → task → `cancelled`, `error: "denied"`, no fallback branch

### Verification (mine — automated)
- [x] Vitest: `validatePlan` rejects cycles, missing deps, duplicate ids, oversized plans, premature synth; auto-injects gate before Tier-3 node; doesn't double-inject when gate already exists (`tests/unit/plan-schema.test.ts`)
- [x] Vitest: `tierForNode` + `requiresApproval` matrix (`tests/unit/tier-policy.test.ts`)
- [x] Vitest: inline-vs-queue mode decisions (`tests/unit/inline-vs-queue.test.ts`)
- [x] Vitest: prompt-boundary tag wrapping + scrubbing + system-note presence + null-upstream rendering (`tests/unit/prompt-boundary.test.ts`)
- [x] Vitest: planner happy path + JSON-extract fallback + invalid-output rejection + recentFiles threading + gate auto-injection in planner output (`tests/unit/planner.test.ts`)
- [x] Vitest: cost-cap throws CostCapExceededError + writes audit row + does not bump on overrun (`tests/unit/record-model-usage.test.ts`)
- [x] Vitest: dispatch `resolveInput` literal/$ref/nested/missing (`tests/unit/dispatch.test.ts`)
- [x] Vitest: runTask internals (`extractRecentFiles` shape tolerance, `nodeFailurePolicy`) (`tests/unit/runtask-internals.test.ts`)
- [x] Vitest: approve/cancel routes — auth (401), ownership (403), missing (404), bad body (400), audit write, Inngest send (`tests/unit/approval-routes.test.ts`)
- [x] `npx tsc --noEmit` clean
- [x] `pnpm test:unit` — 84/84 passing (was 31 from P2; +53 new)
- [x] `pnpm build` clean — `/api/tasks/[id]/approve`, `/api/tasks/[id]/cancel` registered

### Verification (user — manual; see HUMAN_TESTS_P3.md)
- [ ] Real-LLM 3-node plan via `pnpm tsx scripts/dev/seed-task.ts "..."` — task reaches `completed` with non-zero token counts
- [ ] Approval gate → `task.resume {approved:true}` → completes; audit row `approve`
- [ ] Approval gate → `task.resume {approved:false}` → `cancelled`, `error: "denied"`, audit row `deny`
- [ ] Cancel mid-flight → `cancelled` ≤300s, audit row `cancel`
- [ ] Cost cap (synthetic, `TASK_DEFAULT_MAX_COST_MICROS=1`) → `failed` + reason `cost-cap` + audit row `cost-cap-hit`
- [ ] Replay safety: kill Inngest dev mid-run → restart → completed steps not re-executed
- [ ] Prompt-injection real-LLM smoke: imperative attack inside the goal does not produce a malicious plan
- [ ] `ALLOW_OPUS=1` smoke: Opus appears in router logs for hard reasoning prompts

### Notes / handoff to P4 + P7
- Subagents currently dispatch inline within `runTask`'s `step.run` boundaries. The `dispatchSubagent` Inngest function is registered but stubbed; switch to `step.invoke` once parallel fan-out exceeds ~5 per task (finer-grained retry isolation).
- `runApprovalGate` flips task status to `awaiting_approval` and emits a `task-status` event with the gate metadata. P4's `<TaskRun>` UI consumes that event to render Approve/Deny buttons.
- The `dispatchContext.signal` is an `AbortController` per-node. Cost-cap and `task.cancel` currently route through DB-state + `step.waitForEvent` checkpoints; runtime aborts inside long-running tools are a follow-up (the contract — `ToolContext.signal` available on every tool call — is satisfied).
- `task_audit` `plan-override` write is deferred to P7 (chat route is the only producer of user-supplied plans).
- Cost pricing is best-effort via the embedded table; `// TODO(pricing-refresh)` in `usage-tracker.ts` flags the eventual gateway-pricing-API integration.

---

## Phase 4 — Resumable streaming + task UI
**Owner:** claude | **Status:** ✅ Complete (pending user E2E — see [HUMAN_TESTS_P4.md](HUMAN_TESTS_P4.md)) | **Depends on:** P1 done | **Design:** [PHASE_4_DESIGN.md](PHASE_4_DESIGN.md), [PHASE_4_PLAN.md](PHASE_4_PLAN.md)

### Server stream endpoint
- [x] `app/api/tasks/[id]/stream/route.ts` — `maxDuration=300`, TASKS_ENABLED + auth + ownership checks, reads `Last-Event-ID` header (or `?sinceSeq=N` query param fallback), yields backlog from `getTaskEventsSince` then live-tails via `subscribeRedisTaskStream`. Closes early when backlog ends in a terminal event (`task-completed`/`task-failed`) so finished tasks don't hold the connection open. Heartbeat every 15s.

### Wire format helper
- [x] `lib/streaming/task-event-format.ts` — `formatSSE`, `formatHeartbeat`, `parseSSEData`. SSE envelope: `data: {kind, payload}` so the client-side state machine doesn't have to infer kind from the `event:` line.

### EventSource state machine (framework-agnostic)
- [x] `lib/streaming/task-stream-client.ts` — `TaskStreamClient` class with capped exponential backoff (250ms → 4s, max 5 attempts), reconnect URL appends `?sinceSeq=<lastSeq>` for missed-frame replay, dev-only `window.__TASK_STREAM_DEBUG[taskId] = client` debug hook for tests, factory injection so vitest can drive it without a browser

### New UI type
- [x] Added `task-started: { taskId, channelId, summary }` to `CustomUIDataTypes` in `lib/types.ts`
- [x] `components/chat/data-stream-handler.tsx` — on `data-task-started`, registers the task with `TaskRunsProvider.init(...)`. Inline `<TaskRun mode="inline">` rendering inside chat thread is **deferred to P7** (P7 modifies `message.tsx` to mount it; the registration plumbing is ready)

### Frontend components
- [x] `lib/agents/task-runs-reducer.ts` — pure, idempotent-on-seq reducer (no React, no IO) so vitest can drive it in node env; handles every `TaskChannelEvent` kind plus null-safe payloads
- [x] `components/chat/task-runs-provider.tsx` — React context wrapping the reducer; state shape `Map<taskId, TaskRunState>`; mounted in `app/(chat)/layout.tsx`
- [x] `hooks/use-task-run.ts` — composes provider + stream client; exposes `{ state, isConnected, lastError, retry, approve, deny, cancel }`
- [x] `components/chat/task-run.tsx` — `mode: "inline" | "page"` component. Header (status pill + cost + tokens + duration + connection dot), approval card (when `awaiting_approval`), DAG (generation-grouped step list with status pills, sibling steps render horizontally on desktop and stack on mobile), final result block, failure block, Cancel + Reconnect buttons

### New pages
- [x] `app/(chat)/tasks/page.tsx` — list user tasks via `listTasksByUser`; relative time, cost, tokens, link to detail; empty state; TASKS_ENABLED-disabled banner
- [x] `app/(chat)/tasks/[id]/page.tsx` — server-fetches the task via `getTaskById`, renders `<TaskRun mode="page" initial={...} />`. Uses Next's `notFound()` for both missing tasks and tasks owned by someone else (no existence leak)

### Sidebar nav
- [x] `components/chat/app-sidebar.tsx` — `Tasks` link with `ListChecksIcon`. Always rendered for authenticated users; the `/tasks` page itself handles the `TASKS_ENABLED=false` banner

### Test infrastructure
- [x] `app/api/test/seed-task/route.ts` — production-gated test-only endpoint. POST `{goal, status?, plan?, events?}` creates a task + optional `task_event` rows owned by the current authenticated user. Returns 404 in production. Used by Playwright fixtures.

### Verification (mine — automated)
- [x] Vitest: SSE format round-trip + escaping (`tests/unit/task-event-format.test.ts`, 7 tests)
- [x] Vitest: reducer transitions for every event kind; idempotence on duplicate seq; out-of-order drops; terminal-status mapping (`cancelled`/`denied` → cancelled, others → failed) (`tests/unit/task-runs-reducer.test.ts`, 15 tests)
- [x] Vitest: stream route auth (401/403/404/503), backlog flush, header-vs-query precedence, latest-seq passthrough to live-tail (`tests/unit/stream-route.test.ts`, 8 tests)
- [x] Vitest: TaskStreamClient open/message/error/reconnect/maxAttempts/retry()/initialSeq (`tests/unit/task-stream-client.test.ts`, 7 tests)
- [x] `npx tsc --noEmit` clean
- [x] `pnpm test:unit` — 121/121 passing (was 84 from P3; +37 new across format / reducer / route / stream-client)
- [x] `pnpm build` clean — `/tasks`, `/tasks/[id]`, `/api/tasks/[id]/stream`, `/api/test/seed-task` registered
- [x] Playwright spot-check: `tests/e2e/tasks-ui.test.ts` empty-state spec passes in 2.1s. Full suite (5 specs) NOT run end-to-end before handoff — see HUMAN_TESTS_P4.md "Optional: run my Playwright suite" for the command

### Verification (user — manual; see HUMAN_TESTS_P4.md)
- [ ] A. Empty state on `/tasks`
- [ ] B. Real chat-flow ack (deferred to P7 — chat route doesn't emit `data-task-started` yet)
- [ ] C. Live task progress on `/tasks/[id]` (real-LLM seed task)
- [ ] D. Approval gate UX — approve path
- [ ] E. Approval gate UX — deny path
- [ ] F. Cancel mid-flight
- [ ] G. Resumability — close browser, reopen
- [ ] H. Reconnect after stream drop (Network → Offline → Online in DevTools)
- [ ] I. Inngest restart — UI doesn't double-render replayed steps
- [ ] J. Two tabs on the same task
- [ ] K. Mobile / responsive sanity
- [ ] L. `/tasks/[id]` for a missing task → notFound
- [ ] M. `/tasks/[id]` for someone else's task → notFound (no existence leak)

### Notes / handoff to P7

P4 ships everything except the chat-route emission and the inline-in-chat rendering. P7 picks these up:

1. **Emit `data-task-started` from `app/(chat)/api/chat/route.ts`** when `maybeOrchestrate` returns `kind: "queue"`. The part type and the data-stream-handler branch are already in place — P7 just needs to write `dataStream.write({ type: "data-task-started", data: { taskId, channelId, summary } })`.
2. **Render `<TaskRun mode="inline" taskId={...} />` inline in chat messages.** P4's component, hook, and provider are all production-ready. P7 modifies `components/chat/message.tsx` (or wherever assistant message bodies render) to mount it for messages whose `data-task-started` part has registered with the provider. A natural pattern: when an assistant turn contains a `data-task-started` part, render the inline `<TaskRun>` directly below the ack text.
3. **HUMAN_TESTS_P4 test B** (real chat-flow ack) currently lives in HUMAN_TESTS_P4.md as deferred. Once P7 lands, it moves to HUMAN_TESTS_P7.md and is exercised end-to-end ("research X" → ack streams → task panel appears in chat thread → DAG renders).
4. **`task-started` part name vs. `data-task-started`:** AI SDK's `CustomUIDataTypes` keys are bare names (e.g. `"task-started"`); the corresponding stream-part `type` value at runtime is prefixed with `data-` (i.e. `"data-task-started"`). P4 follows that convention. P7 must emit the `data-`-prefixed type.
5. The `data-stream-handler` ignores `data-task-started` parts when no provider is mounted (it would already throw via the context check, but practice is to mount the provider in the chat layout — already done in P4).

### Notes — design decisions worth surfacing

- **Custom SSE response, not `createResumableStreamContext`** — the existing helper is shaped for AI SDK message parts; our envelope is `{kind, payload}` matching `task_event` rows. Direct `ReadableStream` keeps the code small and the wire format inspectable.
- **DAG rendering = list grouped by generation, not a graph viz** — `toGenerations(plan)` already gives topological ranks; vertical generations × horizontal siblings is readable and adds zero dependencies.
- **One global `task-runs-provider`, keyed by taskId** — survives component remounts (so a chat-inline `<TaskRun>` and a `/tasks/[id]` tab share state). Reducer is pure for vitest in node env.
- **Sidebar Tasks link is unconditional, page handles disabled state** — avoids env-shim plumbing; the page renders an "enable TASKS_ENABLED=1" banner when the feature is off.
- **`notFound()` for both missing-task and wrong-owner** — prevents leaking task existence across users.
- **Reducer error mapping**: `task-failed` events with `reason: "cancelled"` or `"denied"` map the UI to `cancelled` status, not `failed`. Matches `runTask`'s lifecycle (denial cancels the task; only true cost-cap / node-failure surfaces as `failed`).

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
