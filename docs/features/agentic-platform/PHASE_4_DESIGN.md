# Phase 4 — Resumable Streaming + Task UI: Design

**Status:** Approved (2026-05-09). Drives the Phase 4 implementation plan.
**Owner:** claude
**Depends on:** P1 (schema, Inngest, channels), P2 (model routing — for the badge that appears mid-task), P3 (orchestrator + approval routes).
**Defers to:** P7 for chat-route emission of `data-task-started` and end-to-end "ask in chat → see queued task panel" flow.

---

## Goal

Give users a live, resumable view of any task — DAG progress, step status, artifacts, approval prompts, and final result — that survives disconnects, browser refreshes, and orchestrator restarts.

### Success criteria

A user can:

1. Open `/tasks` and see a list of their tasks with status, goal, age, cost.
2. Open `/tasks/[id]` and see the task's full plan DAG, step-by-step progress, the running model badge, the final result, and a clear status header.
3. Approve or deny a task that's `awaiting_approval`, inline, with optimistic feedback and server reconciliation.
4. Cancel a task that's pending/running.
5. Close the laptop, reopen later, and the page picks up where it left off — backlog replayed from the durable ledger, then live-tailed from Redis.
6. Survive an Inngest restart: completed steps don't re-render, in-flight steps continue, no duplicate events surface in the UI.

A developer can:

1. Trace a task end-to-end via SSE wire frames (one event per `task_event` row, ordered by `seq`).
2. Render the same `<TaskRun>` component in two contexts (inline-in-chat and full-page) without code branching beyond a `mode` prop.
3. Add a new `TaskChannelEvent` kind by editing one zod union, the formatter, and the reducer — exhaustively type-checked.

### Non-goals

- Emitting `data-task-started` from `app/(chat)/api/chat/route.ts`. P7 owns that.
- Schedule UI (`/tasks/schedules`). P5 owns that.
- Mobile gestures or animation polish beyond standard responsive layout.
- DAG graph visualization with edges/curves. We use a vertical generation list with horizontal sibling rows.
- Multiplexed streams (one connection for many tasks). One EventSource per visible task is fine; the platform's task throughput is far below what HTTP/2 can multiplex naturally per origin.

---

## Architecture

```
                                   ┌──────────────────────────────────┐
                                   │  Postgres: task_event (durable)  │
                                   │  Redis Stream: task:<taskId>     │
                                   └──────────────┬───────────────────┘
                                                  │ getTaskEventsSince + subscribeRedisTaskStream
                                                  │
            POST /approve|/cancel                 ▼
   ┌──────┐  ───────────────────►  ┌──────────────────────────────┐  SSE w/ id=seq
   │ User │                        │ /api/tasks/[id]/stream       │  ───────────────►  ┌────────────────────────┐
   └──────┘  ◄───────────────────  │ (backlog → live-tail)        │                    │  useTaskRun hook       │
              data-task-started     └──────────────────────────────┘                    │  EventSource +         │
              (P7 emits later)                                                          │  reconnect w/ sinceSeq │
                                                                                       └───────────┬────────────┘
                                                                                                   │
                                                                       ┌───────────────────────────┴─────────────┐
                                                                       │                                          │
                                                          components/chat/task-run.tsx          app/(chat)/tasks/[id]/page.tsx
                                                          (inline mount in chat,                (full-page detail; uses TaskRun)
                                                           when data-task-started fires)
                                                                       │
                                                                       ▼
                                                          components/chat/task-runs-provider.tsx
                                                          (keyed-by-taskId reducer; survives
                                                           component remounts)
```

### Three architectural decisions

1. **Custom SSE response, not `createResumableStreamContext`.** The existing helper is shaped for AI SDK message parts. Our events are `TaskLifecycleEvent | ToolProgressPayload`. A direct `ReadableStream` writer keeps the type narrow and the wire format simple (`id: <seq>\nevent: <kind>\ndata: <json>\n\n`). EventSource respects `Last-Event-ID` natively; no extra tooling needed.

2. **DAG rendering = ordered list grouped by generation, not a graph.** Plans are 1–40 nodes with explicit `dependsOn[]`. `toGenerations(plan)` from P3 already gives the topological ranks. We render each generation as a row with sibling steps stacked vertically inside it. Production-grade, no extra dependency.

3. **One global `task-runs-provider`, keyed by taskId.** Not per-component state, not per-task provider. Lets the same task render in chat-inline and `/tasks/[id]` simultaneously without state divergence. State shape: `{ [taskId]: TaskRunState }`. Reducer mirrors the `tool-runs-provider` pattern (one switch per event kind), but the shapes and lifecycle are different enough to warrant a parallel file rather than overloading the existing one.

---

## Components

| File | Purpose |
|---|---|
| `app/api/tasks/[id]/stream/route.ts` | SSE endpoint. Owns auth, backlog→live cutover, heartbeat every 15s, clean abort on client disconnect. Honors `Last-Event-ID` header AND `?sinceSeq=N` query param (header wins when both present). |
| `lib/streaming/task-event-format.ts` | `formatSSE({ id, kind, data })` and `parseSSE(MessageEvent)`. Single source of truth for wire format. Exhaustive over `TaskChannelEvent.kind`. |
| `hooks/use-task-run.ts` | EventSource wrapper. Returns `{ state, isConnected, lastError, retry, approve, deny, cancel }`. Reconnect with capped exponential backoff (250ms → 4s, max 5 attempts). Tracks last seen `seq` for resume. |
| `components/chat/task-runs-provider.tsx` | React context + reducer. State shape: `{ [taskId]: { status, plan, steps: Map<nodeId, StepState>, events: TaskChannelEvent[] (ring buffer of 200), generationOrder: nodeId[][], finalResult, lastSeq } }`. Pure functions. |
| `components/chat/task-run.tsx` | The visual component. `mode: "inline" \| "page"`. Renders status header (status + cost + tokens + duration), DAG (generations × siblings with status pills), approval card when `awaiting_approval`, final result block when `completed`/`failed`/`cancelled`. |
| `components/chat/data-stream-handler.tsx` | Extend existing handler: on `data-task-started` part, register the taskId with the provider and (in chat context) render an inline `<TaskRun mode="inline">`. |
| `lib/types.ts` | Add `data-task-started: { taskId, channelId, summary }` to `CustomUIDataTypes`. |
| `app/(chat)/tasks/page.tsx` | Server component. `listTasksByUser(session.user.id)`. Table: status, goal, age, cost, link. |
| `app/(chat)/tasks/[id]/page.tsx` | Server component. Fetch task row server-side via `getTaskById`, render `<TaskRun mode="page" initialTask={...} />`. The component opens SSE without `sinceSeq` on first load — backlog flushes the entire `task_event` history before live-tailing, so the page renders the full state on connect. |
| Sidebar nav | Extend existing sidebar with a `/tasks` link so users can find their list. |

---

## Data flow / lifecycle

1. **Task already exists** (P3 wrote it; later P7 will create it from chat). Either user navigates to `/tasks/[id]` or P7 emits `data-task-started` and chat mounts `<TaskRun mode="inline">`.
2. Component asks the provider: do you have state for `taskId`? If no, dispatch `task-init` (status=`pending` + `initialTask` if available).
3. `useTaskRun(taskId)` opens `EventSource("/api/tasks/[id]/stream")`. First time = no `?sinceSeq`. Reconnect = `?sinceSeq=<lastSeenSeq>`.
4. Endpoint: backlog from `getTaskEventsSince(taskId, sinceSeq ?? 0)` → flush as SSE frames → switch to `subscribeRedisTaskStream(taskId, latestSeq)` → flush live frames. Heartbeat comment line `: keepalive\n\n` every 15s to keep the connection alive across proxies.
5. Each frame → `provider.dispatch({ type: kind, payload, seq })`. Reducer updates `state[taskId]`. Components rerender.
6. **Approval UX**: when `state[taskId].status === 'awaiting_approval'`, the approval card from the latest `task-status` event payload is rendered with Approve/Deny buttons. Click → POST `/api/tasks/[id]/approve {approved: true|false}` (routes exist from P3). Optimistic local status update; server confirms via the next `task-status` event.
7. **Cancel UX**: button visible while status ∈ {pending, planning, running, awaiting_approval}. POST `/api/tasks/[id]/cancel`.
8. **Disconnect / resume**: EventSource fires `error` → hook waits backoff → reconnects with `?sinceSeq`. Endpoint replays the gap. Reducer is idempotent on `seq` (drops anything ≤ lastSeenSeq).

---

## Error handling

| Failure | Behavior |
|---|---|
| Task not owned by current user | 403 from endpoint. Hook surfaces `lastError = "forbidden"`. UI shows "You don't have access to this task." |
| Task ID doesn't exist | 404. UI shows "Task not found." |
| Redis unavailable | Endpoint falls back to DB polling (`subscribeRedisTaskStream` already does this per P1). Stream still works, slower live updates. |
| EventSource error / network drop | Hook reconnects with backoff + `sinceSeq`. UI shows a small "reconnecting…" indicator. After 5 failed reconnects, stop and show "Disconnected — refresh to retry." |
| Approve/Deny POST fails | Toast error, UI reverts optimistic update, server's next event re-establishes truth. |
| Cancel POST fails | Toast error, no state change. Button remains clickable. |
| Component unmounts (chat scrolled away) | EventSource closed in cleanup. State persists in provider so a remount picks up where it left off. |
| Server response is not text/event-stream (e.g. 500 HTML) | Hook treats as fatal, shows "Stream unavailable." Does not retry. |

---

## Test plan

### Automated (the loop I run until clean)

| Layer | File | What it verifies |
|---|---|---|
| Unit | `tests/unit/task-event-format.test.ts` | Round-trip every `TaskChannelEvent.kind`; SSE escaping of newlines in payload; parseSSE handles `Last-Event-ID` semantics. |
| Unit | `tests/unit/task-runs-reducer.test.ts` | Reducer transitions for every event kind; idempotence on duplicate seq; out-of-order seq drops; init from a server-fetched task row; final-result rendering for completed/failed/cancelled. |
| Unit | `tests/unit/use-task-run.test.tsx` | Mocked EventSource: open, receive, reconnect with `sinceSeq`, error after N retries, cleanup on unmount, approve/deny/cancel POST happy paths and failures. |
| Unit | `tests/unit/stream-route.test.ts` | Auth (401/403), 404, backlog flush, query-param vs header precedence, heartbeat emission, abort propagation when client disconnects. |
| Integration | `tests/unit/stream-route-integration.test.ts` | Synthetic `publishTaskEvent` calls feed the stream route; verify ordered, no-duplicate, resumes-from-seq across a fake reconnect. |
| Build + typecheck | — | `npx tsc --noEmit` clean and `pnpm build` clean. |
| Playwright | `tests/e2e/tasks-ui.spec.ts` | (1) `/tasks` lists seeded tasks. (2) `/tasks/[id]` mounts, opens stream, reflects seeded events. (3) Approval flow: awaiting_approval task → click Approve → POST observed → status updates. (4) Reconnect: programmatically close the EventSource, confirm UI reconnect indicator, recovery. |
| Real Inngest dev integration | `tests/e2e/inngest-task-roundtrip.spec.ts` | Boot Next dev + Inngest dev, run `scripts/dev/seed-task.ts` with a 3-node plan, open `/tasks/[id]` via Playwright, wait for `task-completed`, assert DAG and final result render. |
| Visual QA via Playwright | `tests/e2e/tasks-visual.spec.ts` | Capture screenshots for: pending, awaiting_approval, running w/ progress, completed, failed, reconnecting indicator. Iterate on layout/copy as needed. |

### Manual (`HUMAN_TESTS_P4.md`, your loop)

A. Real chat-flow ack (deferred until P7): "research X" → ack streams → task panel appears in chat thread.
B. Mobile/desktop responsive sanity check on `/tasks` and `/tasks/[id]`.
C. Open `/tasks/[id]` in two tabs simultaneously; both update.
D. Open `/tasks/[id]`, lock laptop for 5 minutes, unlock — reconnect picks up cleanly with no duplicate steps.
E. Approval gate from a real task (not a synthetic one); confirm audit row.
F. Visual review of empty states ("No tasks yet").
G. Cancel mid-flight; confirm UI flips to `cancelled` and final state is correct.

---

## Deferrals to P7 (the handoff block)

These items live in P4's surface area but cannot be exercised end-to-end until P7 wires `maybeOrchestrate` into the chat route. P4 implements them, tests them with synthetic events, and adds a `P4 → P7 HANDOFF` block in `PROGRESS.md`:

1. **Emission of `data-task-started` from `app/(chat)/api/chat/route.ts`.** P4 adds the `CustomUIDataTypes` entry, the part schema, and the `data-stream-handler` branch. P7 emits the part inside `createUIMessageStream`.
2. **Inline `<TaskRun mode="inline">` in the live chat thread.** P4 wires the data-stream-handler branch and verifies via a synthetic part injection in tests. P7 actually triggers it from the route.
3. **End-to-end "ask in chat → see queued task panel"** human test. Lives in `HUMAN_TESTS_P7.md`, not `HUMAN_TESTS_P4.md`.

Anything else discovered during implementation that touches the chat route gets added to the same handoff block.

---

## Out-of-scope (for clarity)

- Schedule list UI — P5.
- `maybeOrchestrate` heuristic gate — P7.
- Task search / filtering on `/tasks` — future (small enough to add in P8 or after).
- Real-time cost/budget UI beyond the running cost shown on the task row — P3 already records the data; P4 just renders it.
- Notification/email on task completion — out of platform scope.
