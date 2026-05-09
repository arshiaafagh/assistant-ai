# Phase 4 Implementation Plan — Resumable Streaming + Task UI

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a live, resumable task UI — DAG progress, step status, approval prompts, final result — that survives disconnects, browser refreshes, and orchestrator restarts.

**Architecture:** Custom SSE endpoint streams `task_event` rows (backlog from Postgres, then live-tail via Redis). React hook owns the EventSource + reconnect with `Last-Event-ID` / `?sinceSeq=N`. A keyed-by-taskId reducer (pure function for vitest) feeds a `<TaskRun>` component used both inline-in-chat and on `/tasks/[id]`.

**Tech Stack:** Next.js 16 App Router, React 19, EventSource API, Vitest (node env), Playwright, drizzle/Postgres, Redis Streams (already wired in P1), Tailwind/shadcn UI primitives, lucide icons.

**Spec:** [PHASE_4_DESIGN.md](PHASE_4_DESIGN.md).

---

## File map

| File | Status | Responsibility |
|---|---|---|
| `lib/streaming/task-event-format.ts` | NEW | `formatSSE` + `parseSSE`. Single source of wire format. |
| `lib/agents/task-runs-reducer.ts` | NEW | Pure reducer + types. No React. Vitest-testable in node env. |
| `app/api/tasks/[id]/stream/route.ts` | NEW | SSE endpoint. Auth + backlog + live-tail + heartbeat. |
| `lib/types.ts` | MODIFY | Add `task-started` to `CustomUIDataTypes`. |
| `components/chat/task-runs-provider.tsx` | NEW | React context wrapping the reducer state. |
| `hooks/use-task-run.ts` | NEW | EventSource + reconnect + approve/deny/cancel actions. |
| `components/chat/task-run.tsx` | NEW | The visual component. `mode: "inline" \| "page"`. |
| `components/chat/data-stream-handler.tsx` | MODIFY | Branch on `data-task-started`. |
| `app/(chat)/tasks/page.tsx` | NEW | Task list (server component). |
| `app/(chat)/tasks/[id]/page.tsx` | NEW | Task detail (server component → client `<TaskRun>`). |
| `components/chat/app-sidebar.tsx` | MODIFY | Add `/tasks` link (Tasks nav item). |
| `app/(chat)/layout.tsx` | MODIFY | Mount `<TaskRunsProvider>` so state persists across pages. |
| `tests/unit/task-event-format.test.ts` | NEW | SSE round-trip + escaping + parse. |
| `tests/unit/task-runs-reducer.test.ts` | NEW | Reducer transitions, idempotence, ordering. |
| `tests/unit/stream-route.test.ts` | NEW | Auth, backlog, abort, heartbeat. |
| `tests/unit/use-task-run.test.ts` | NEW | Mocked EventSource + reconnect + actions. |
| `tests/e2e/tasks-ui.spec.ts` | NEW | Playwright UI flows + reconnect. |
| `tests/e2e/tasks-visual.spec.ts` | NEW | Screenshot QA across states. |
| `tests/e2e/inngest-task-roundtrip.spec.ts` | NEW | Real Inngest dev integration. |
| `docs/features/agentic-platform/HUMAN_TESTS_P4.md` | NEW | Manual test runbook for the user. |
| `docs/features/agentic-platform/PROGRESS.md` | MODIFY | Mark Phase 4 done; add P4→P7 handoff block. |

---

## Conventions

- **Vitest is node-env only** (`vitest.config.ts`). Keep the reducer pure (no React), and test the hook by mocking `EventSource` against the hook's logic via React Testing Library only if needed — but since the hook's logic is dominated by a small state machine over EventSource events, we'll **extract** the EventSource-driven state machine into a `lib/streaming/task-stream-client.ts` pure class that vitest can drive directly. The React hook wraps it. This avoids needing jsdom.
- **TASKS_ENABLED gating**: every server route checks `TASKS_ENABLED`; UI pages render an "enable tasks" banner instead of crashing when disabled.
- **Test file naming**: `.test.ts` only (matches existing `vitest.config.ts` glob).
- **Commit cadence**: one commit per task. Conventional `feat(p4): ...` / `test(p4): ...`.

---

### Task 0: Baseline check

**Files:** none (read-only).

- [ ] **Step 1: Confirm we're in the worktree on the right branch**

```bash
cd /Users/arshiaafagh/Documents/code/assistant-ai/.claude/worktrees/magical-khayyam-6b2d5d
git status --short
git log --oneline -3
```

Expected: clean working tree (after design+plan commits), HEAD at `feat: Phase 2 + Phase 3 …` ancestor.

- [ ] **Step 2: Typecheck baseline**

```bash
npx tsc --noEmit
```

Expected: clean.

- [ ] **Step 3: Unit test baseline**

```bash
pnpm test:unit
```

Expected: 84/84 (or whatever the current count is) passing.

- [ ] **Step 4: Build baseline**

```bash
pnpm build
```

Expected: clean.

If any of these fail, STOP and report. Do not start P4 on a broken baseline.

---

### Task 1: SSE wire format

**Files:**
- Create: `lib/streaming/task-event-format.ts`
- Test: `tests/unit/task-event-format.test.ts`

- [ ] **Step 1: Write failing tests**

Cover: `formatSSE` produces `id: <seq>\nevent: <kind>\ndata: <json>\n\n`; multiline payloads have `data:` prefixed on each line; `formatHeartbeat()` returns `: keepalive\n\n`; `parseSSE` extracts `{ id, kind, data }` from a `MessageEvent` shape.

- [ ] **Step 2: Run, verify FAIL**

```bash
pnpm test:unit -- task-event-format
```

- [ ] **Step 3: Implement minimally**

Functions:
- `formatSSE({ id: number; event: string; data: unknown }): string`
- `formatHeartbeat(): string` → `": keepalive\n\n"`
- `parseSSEData<T>(rawData: string): T` — `JSON.parse` with type assertion

JSON should serialize cleanly; SSE spec says any literal `\n` in the data must be split into multiple `data:` lines, but since we always emit `JSON.stringify(payload)` (no raw newlines) we just need to assert there are none in tests and split if they appear (defensive `data.split("\n").map(l => "data: " + l).join("\n")`).

- [ ] **Step 4: Verify PASS + typecheck**

```bash
pnpm test:unit -- task-event-format
npx tsc --noEmit
```

- [ ] **Step 5: Commit**

```bash
git add lib/streaming/task-event-format.ts tests/unit/task-event-format.test.ts
git commit -m "feat(p4): SSE wire format helpers for task event stream"
```

---

### Task 2: Task runs reducer (pure function)

**Files:**
- Create: `lib/agents/task-runs-reducer.ts`
- Test: `tests/unit/task-runs-reducer.test.ts`

State shape (export from this file):

```ts
import type { Task, TaskEvent } from "@/lib/db/schema";
import type { TaskPlan, PlanNode } from "@/lib/agents/plan-schema";

export type TaskRunStepState = {
  nodeId: string;
  kind: PlanNode["kind"];
  status: "pending" | "running" | "done" | "failed" | "skipped" | "cancelled";
  title?: string;
  startedAt?: number;
  completedAt?: number;
  output?: unknown;
  error?: string;
};

export type ApprovalGateState = {
  nodeId: string;
  tier: string;
  rationale?: string;
  summary?: string;
};

export type TaskRunState = {
  taskId: string;
  status: Task["status"];
  goal: string;
  plan: TaskPlan | null;
  steps: Record<string, TaskRunStepState>; // by nodeId
  generationOrder: string[][];             // [[nodeId,...], ...]
  approvalGate: ApprovalGateState | null;
  finalResult: unknown;
  error: string | null;
  costUsdMicros: number;
  tokensInput: number;
  tokensOutput: number;
  startedAt: number | null;
  completedAt: number | null;
  lastSeq: number;
};

export type TaskRunInit = {
  taskId: string;
  goal: string;
  status: Task["status"];
  plan: TaskPlan | null;
  costUsdMicros?: number;
  tokensInput?: number;
  tokensOutput?: number;
  startedAt?: number | null;
  completedAt?: number | null;
};

export function initTaskRunState(init: TaskRunInit): TaskRunState;
export function applyTaskEvent(prev: TaskRunState, evt: TaskEvent): TaskRunState;
```

Reducer rules:
- If `evt.seq <= prev.lastSeq` → return `prev` (idempotent, drops dups and out-of-order).
- `task-plan`: set `plan`, recompute `generationOrder` via `toGenerations`, seed `steps` with `pending` entries.
- `task-status`: set `status`; if payload contains `approvalGate` (kind: gate metadata), set `approvalGate`; else clear it.
- `task-step-started`: mark step `running` + `startedAt`.
- `task-step-completed`: mark step `done`/`failed`/`skipped`/`cancelled` per payload + `completedAt` + `output`/`error`.
- `task-completed`: set `status="completed"`, `finalResult`, `completedAt`.
- `task-failed`: set `status="failed"`, `error`, `completedAt`.
- Always bump `lastSeq` on accepted events.

- [ ] **Step 1: Write failing tests**

Tests:
1. `initTaskRunState` from a pending task returns `status: "pending"`, empty steps, `lastSeq: 0`.
2. `applyTaskEvent` with `task-plan` seeds `steps` and `generationOrder` per `toGenerations`.
3. `applyTaskEvent` with `task-step-started` flips that step to `running`.
4. `applyTaskEvent` with `task-step-completed` flips status + sets output.
5. Out-of-order `seq` (≤ lastSeq) is dropped.
6. `task-completed` sets `finalResult` and `status: "completed"`.
7. `task-failed` sets `error` and `status: "failed"`.
8. `task-status` with `awaiting_approval` + gate payload sets `approvalGate`.
9. `task-status` clearing approval (status `running`) clears `approvalGate`.

- [ ] **Step 2: Run, verify FAIL**

```bash
pnpm test:unit -- task-runs-reducer
```

- [ ] **Step 3: Implement**

Pure functions, no React, no IO. Import `toGenerations` from `lib/agents/plan-schema.ts`.

- [ ] **Step 4: Verify PASS + typecheck**

- [ ] **Step 5: Commit**

```bash
git add lib/agents/task-runs-reducer.ts tests/unit/task-runs-reducer.test.ts
git commit -m "feat(p4): pure reducer for task run state"
```

---

### Task 3: SSE stream endpoint

**Files:**
- Create: `app/api/tasks/[id]/stream/route.ts`
- Test: `tests/unit/stream-route.test.ts`

Endpoint shape:
- `export const dynamic = "force-dynamic"` (kept harmlessly; route is uncached anyway).
- `export const maxDuration = 300`.
- `GET(req, { params })`:
  1. Check `TASKS_ENABLED` → 503 if off.
  2. `auth()` → 401 if no session.
  3. `getTaskById(id)` → 404 if missing.
  4. Ownership check → 403.
  5. Resolve `sinceSeq`: prefer `Last-Event-ID` header; fall back to `?sinceSeq=N`; default `0`.
  6. Build a `ReadableStream` whose `start` controller writes:
     - Backlog from `getTaskEventsSince(taskId, sinceSeq)` formatted via `formatSSE`.
     - Live tail via `subscribeRedisTaskStream(taskId, latestSeqAfterBacklog)` — `for await (const evt of …)` formatting each.
     - Heartbeat: an interval running `formatHeartbeat()` every 15s.
     - Cleanup: `req.signal.addEventListener("abort", …)` clears interval and breaks the loop.
  7. Return `new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" } })`.

- [ ] **Step 1: Write failing tests**

Tests (mock `auth`, `getTaskById`, `getTaskEventsSince`, `subscribeRedisTaskStream`, `feature-flags`):
1. TASKS_ENABLED=false → 503.
2. No session → 401.
3. Task not found → 404.
4. Wrong owner → 403.
5. Happy path: returns 200 with `text/event-stream`, body starts with backlog SSE frames in seq order.
6. `?sinceSeq=5` is forwarded to `getTaskEventsSince`.
7. `Last-Event-ID: 7` header beats `?sinceSeq=5`.

- [ ] **Step 2: Run, verify FAIL**

- [ ] **Step 3: Implement**

Use the same module-mocking pattern as `tests/unit/approval-routes.test.ts`. Reading the body in tests: `await new Response(stream).text()` after the controller closes (provide a finite mock generator for `subscribeRedisTaskStream` that yields nothing and returns).

- [ ] **Step 4: Verify PASS + typecheck**

- [ ] **Step 5: Commit**

```bash
git add app/api/tasks/[id]/stream/route.ts tests/unit/stream-route.test.ts
git commit -m "feat(p4): SSE stream endpoint with backlog + live-tail"
```

---

### Task 4: Stream client (the EventSource state machine, framework-agnostic)

**Files:**
- Create: `lib/streaming/task-stream-client.ts`
- Test: `tests/unit/task-stream-client.test.ts`

Pure class, no React. Wraps an `EventSource`-like dependency (injectable for tests):

```ts
export type StreamEventHandler = (evt: { id: number; kind: string; data: unknown }) => void;
export type StreamStateHandler = (state: { isConnected: boolean; lastError: string | null; attempts: number }) => void;

export interface EventSourceLike {
  addEventListener(type: "message" | "error" | "open", listener: (e: any) => void): void;
  close(): void;
}
export type EventSourceFactory = (url: string) => EventSourceLike;

export class TaskStreamClient {
  constructor(opts: {
    taskId: string;
    initialSeq?: number;
    factory: EventSourceFactory;     // defaults to (url) => new EventSource(url, { withCredentials: true })
    onEvent: StreamEventHandler;
    onState: StreamStateHandler;
    maxAttempts?: number;            // default 5
    backoffBaseMs?: number;          // default 250
    backoffCapMs?: number;           // default 4000
    now?: () => number;              // for test determinism
    setTimeoutFn?: (cb: () => void, ms: number) => unknown;
    clearTimeoutFn?: (h: unknown) => void;
  });

  start(): void;
  stop(): void;
  retry(): void;          // resets attempts, reconnects now
  get lastSeq(): number;
}
```

Behavior:
- On open, set `isConnected: true`, reset `attempts`.
- On message, parse `evt.data` JSON, call `onEvent`. Track `lastSeq = max(lastSeq, evt.lastEventId as number)`.
- On error, close, schedule a reconnect with `min(backoffCap, base * 2^attempts)`. After `maxAttempts`, set `lastError = "disconnected"`, stop retrying.
- Reconnect URL appends `?sinceSeq=<lastSeq>` (so the route can replay missed frames).

- [ ] **Step 1: Write failing tests**

Drive a `FakeEventSource` factory that captures listeners. Assert: open → state.isConnected; message → onEvent + lastSeq updated; error → reconnect after backoff; max attempts → stops; retry() resets and reconnects; URL contains `sinceSeq` after first reconnect.

- [ ] **Step 2: Run, verify FAIL**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Verify PASS + typecheck**

- [ ] **Step 5: Commit**

```bash
git add lib/streaming/task-stream-client.ts tests/unit/task-stream-client.test.ts
git commit -m "feat(p4): EventSource state machine with reconnect"
```

---

### Task 5: React hook + context provider

**Files:**
- Create: `hooks/use-task-run.ts`
- Create: `components/chat/task-runs-provider.tsx`

The hook composes Task 4 (stream client) with Task 2 (reducer) and exposes a stable React API:

```tsx
// task-runs-provider.tsx — stores Map<taskId, TaskRunState>, exposes registerTask + ingest + state map
export function TaskRunsProvider({ children }: { children: ReactNode }) { ... }
export function useTaskRunsContext(): { state: Map<string, TaskRunState>; init: (init: TaskRunInit) => void; ingest: (evt: TaskEvent) => void };

// hooks/use-task-run.ts
export function useTaskRun(taskId: string, initial?: TaskRunInit): {
  state: TaskRunState | undefined;
  isConnected: boolean;
  lastError: string | null;
  retry: () => void;
  approve: () => Promise<void>;
  deny: () => Promise<void>;
  cancel: () => Promise<void>;
};
```

- The provider's `ingest` calls `applyTaskEvent`. State map is replaced with a new Map for React update semantics.
- The hook starts a `TaskStreamClient` on mount (default factory uses `new EventSource(url, { withCredentials: true })`), stops on unmount.
- `approve/deny/cancel` POST to the existing P3 routes; on response error, toast via `sonner` (already in deps); state reconciles on next event.

No vitest tests for the React hook itself — its non-trivial logic lives in Tasks 2 and 4 which are already tested. We exercise the hook via Playwright in Task 11.

- [ ] **Step 1: Implement provider**

- [ ] **Step 2: Implement hook**

- [ ] **Step 3: Typecheck**

```bash
npx tsc --noEmit
```

- [ ] **Step 4: Commit**

```bash
git add hooks/use-task-run.ts components/chat/task-runs-provider.tsx
git commit -m "feat(p4): React provider + useTaskRun hook"
```

---

### Task 6: TaskRun visual component

**Files:**
- Create: `components/chat/task-run.tsx`

Props:

```tsx
export type TaskRunMode = "inline" | "page";
export interface TaskRunProps {
  taskId: string;
  initial?: TaskRunInit; // server-rendered hydration
  mode?: TaskRunMode;
}
```

Sections:
1. **Header**: status pill (`StatusBadge`), goal (truncated in inline mode), running cost ($X.XXXX), tokens, duration, connection indicator (small dot: green/yellow/red).
2. **Approval card** (when `state.status === "awaiting_approval"`): tier, rationale, summary, Approve / Deny buttons with loading state.
3. **DAG**: render `generationOrder` as a vertical list of generation blocks; each generation shows its sibling steps as horizontal cards with status pill + step kind icon + title + (when `running`) a spinner.
4. **Final result** (when `completed`): pretty-print final output (string → text; object → JSON in `<pre>`).
5. **Error** (when `failed`/`cancelled`): error message + button to view audit log link (`/tasks/[id]` if mode=inline) or just the message.
6. **Actions**: Cancel button when status is in-flight.

Use Tailwind + existing shadcn primitives (`Button`, `Card`, etc. from `components/ui/`). Lucide icons for step kinds (Wrench=tool, Bot=subagent, ShieldAlert=approval-gate, Combine=synthesize).

- [ ] **Step 1: Implement**

- [ ] **Step 2: Typecheck**

- [ ] **Step 3: Commit**

```bash
git add components/chat/task-run.tsx
git commit -m "feat(p4): TaskRun component (inline + page modes)"
```

---

### Task 7: lib/types.ts — `data-task-started` part

**Files:**
- Modify: `lib/types.ts`

Add:
```ts
"task-started": { taskId: string; channelId: string; summary: string };
```
to `CustomUIDataTypes`.

- [ ] **Step 1: Edit**

- [ ] **Step 2: Typecheck**

- [ ] **Step 3: Commit**

```bash
git add lib/types.ts
git commit -m "feat(p4): add task-started UI data part type"
```

---

### Task 8: data-stream-handler integration

**Files:**
- Modify: `components/chat/data-stream-handler.tsx`

Add a branch:
```ts
if (delta.type === "data-task-started") {
  const data = delta.data as { taskId: string; channelId: string; summary: string };
  initTaskRun({
    taskId: data.taskId,
    goal: data.summary,
    status: "pending",
    plan: null,
  });
  // Track in a list keyed by message so chat thread can render TaskRun anchored
  // to this assistant turn — defer the actual rendering wiring to message.tsx
  // when P7 lands; for now, the provider knows about the task.
  continue;
}
```

Note: P4 only registers the task with the provider; the actual inline rendering inside chat messages is done by P7 (which will modify `message.tsx` to render `<TaskRun mode="inline">` next to the assistant ack message). Document this in the P4→P7 handoff block.

- [ ] **Step 1: Edit**

- [ ] **Step 2: Typecheck**

- [ ] **Step 3: Commit**

```bash
git add components/chat/data-stream-handler.tsx
git commit -m "feat(p4): handle data-task-started by registering with provider"
```

---

### Task 9: Mount provider in chat layout

**Files:**
- Modify: `app/(chat)/layout.tsx`

Wrap children in `<TaskRunsProvider>` so the same task state is shared across `/`, `/tasks`, and `/tasks/[id]`.

- [ ] **Step 1: Read current layout**

- [ ] **Step 2: Edit (wrap children)**

- [ ] **Step 3: Typecheck + Build**

```bash
pnpm build
```

- [ ] **Step 4: Commit**

```bash
git add app/\(chat\)/layout.tsx
git commit -m "feat(p4): mount TaskRunsProvider in chat layout"
```

---

### Task 10: /tasks list page

**Files:**
- Create: `app/(chat)/tasks/page.tsx`

Server component:
- Auth check; redirect `/login` if no session.
- `listTasksByUser({ userId, limit: 50 })`.
- TASKS_ENABLED=false → render an info card: "Task system disabled — set TASKS_ENABLED=1 to use durable tasks."
- Render a table: status pill, goal (truncated), age (relative time), cost (formatted micros → USD), link to `/tasks/[id]`.
- Empty state: "No tasks yet."

Use existing UI primitives. Include `<Suspense>` boundary if needed.

- [ ] **Step 1: Implement**

- [ ] **Step 2: Build**

- [ ] **Step 3: Commit**

```bash
git add app/\(chat\)/tasks/page.tsx
git commit -m "feat(p4): /tasks list page"
```

---

### Task 11: /tasks/[id] detail page

**Files:**
- Create: `app/(chat)/tasks/[id]/page.tsx`

Server component:
- Auth + ownership check (404 / `notFound()` for missing or wrong-owner — don't leak existence).
- TASKS_ENABLED gate as in Task 10.
- Fetch task row; render `<TaskRun taskId={...} initial={...} mode="page" />`. The component opens its own SSE.

- [ ] **Step 1: Implement**

- [ ] **Step 2: Build**

- [ ] **Step 3: Commit**

```bash
git add app/\(chat\)/tasks/\[id\]/page.tsx
git commit -m "feat(p4): /tasks/[id] detail page"
```

---

### Task 12: Sidebar Tasks link

**Files:**
- Modify: `components/chat/app-sidebar.tsx`

Insert a `SidebarMenuItem` linking to `/tasks` between "New chat" and "Delete all". Use `ListChecksIcon` from `lucide-react`. Only render when `TASKS_ENABLED` (read via a tiny `'use client'`-safe `NEXT_PUBLIC_TASKS_ENABLED` env shim, OR always show and let the page render the gate banner — pick the latter for simplicity, less env plumbing).

- [ ] **Step 1: Edit**

- [ ] **Step 2: Build**

- [ ] **Step 3: Commit**

```bash
git add components/chat/app-sidebar.tsx
git commit -m "feat(p4): sidebar Tasks link"
```

---

### Task 13: Playwright UI flows

**Files:**
- Create: `tests/e2e/tasks-ui.spec.ts`

Test scenarios:
1. Authenticated user navigates to `/tasks`, sees seeded tasks, click → detail page loads.
2. Detail page renders the DAG of a `completed` seeded task (we seed via direct DB insert + `task_event` rows in a test helper).
3. Detail page renders the approval card for a seeded `awaiting_approval` task; click Approve → POST observed (intercept with `page.route`); the test then pushes a `task-status running` event into the `task_event` table + Redis (or just into Redis — the route reads backlog from DB so DB is enough), and the UI flips status.
4. Reconnect: open the detail page, evaluate `window.dispatchEvent(...)` to close the EventSource (we'll expose a debug hook on `window.__TASK_STREAM_DEBUG` in dev only — see below), confirm UI shows reconnecting indicator and recovers.

Helper additions:
- `tests/helpers.ts` — add `seedTask({ status, goal, events })` that talks directly to Postgres.
- In `lib/streaming/task-stream-client.ts`, when `process.env.NODE_ENV !== "production"`, set a `window.__TASK_STREAM_DEBUG[taskId] = client` so tests can call `client.simulateError()`.

Use existing auth fixture (`tests/fixtures.ts`).

- [ ] **Step 1: Implement seedTask helper**

- [ ] **Step 2: Implement debug hook in stream client**

- [ ] **Step 3: Write the spec**

- [ ] **Step 4: Run**

```bash
pnpm test tests/e2e/tasks-ui.spec.ts
```

Iterate until green.

- [ ] **Step 5: Commit**

```bash
git add tests/e2e/tasks-ui.spec.ts tests/helpers.ts lib/streaming/task-stream-client.ts
git commit -m "test(p4): Playwright UI flows + reconnect"
```

---

### Task 14: Visual screenshot QA

**Files:**
- Create: `tests/e2e/tasks-visual.spec.ts`

Capture screenshots for: pending, awaiting_approval, running with progress, completed, failed, reconnecting indicator. Each screenshot saved to `tests/e2e/__screenshots__/`. I'll review them and iterate on layout/copy as needed before committing.

- [ ] **Step 1: Write spec**

- [ ] **Step 2: Run, capture screenshots**

- [ ] **Step 3: Review each visually; iterate on TaskRun styling/copy if rough**

- [ ] **Step 4: Commit**

```bash
git add tests/e2e/tasks-visual.spec.ts tests/e2e/__screenshots__/
git commit -m "test(p4): visual QA screenshots across task states"
```

---

### Task 15: Real Inngest dev integration test

**Files:**
- Create: `tests/e2e/inngest-task-roundtrip.spec.ts`

Boot `pnpm inngest:dev` as a child process for the test (or assume the user has it running and skip with a note if `:8288` is unreachable). Run `scripts/dev/seed-task.ts` programmatically with a small 3-node plan (we can plant a `plan` directly to skip the planner LLM call for determinism). Open `/tasks/[id]`, wait up to 60s for `task-completed` event, assert UI renders the final result.

This test is the "real Inngest" verification gate; if it passes, P4 is functionally proven against the real durable workflow.

- [ ] **Step 1: Write the spec (with sensible skip-if-no-inngest fallback)**

- [ ] **Step 2: Run**

```bash
pnpm inngest:dev &  # in another terminal
pnpm test tests/e2e/inngest-task-roundtrip.spec.ts
```

- [ ] **Step 3: Commit**

```bash
git add tests/e2e/inngest-task-roundtrip.spec.ts
git commit -m "test(p4): real Inngest dev round-trip integration"
```

---

### Task 16: Docs — HUMAN_TESTS_P4 + PROGRESS update

**Files:**
- Create: `docs/features/agentic-platform/HUMAN_TESTS_P4.md`
- Modify: `docs/features/agentic-platform/PROGRESS.md`

`HUMAN_TESTS_P4.md` mirrors `HUMAN_TESTS_P3.md`:
- Setup (env, dev servers).
- Test A–G from the spec (real chat-flow ack — mark deferred-to-P7; mobile/desktop; two tabs; lock laptop 5min; approval gate from real task; visual review; cancel mid-flight).
- "What automation already covers (you don't need to redo)" section listing the unit + Playwright tests.

`PROGRESS.md`:
- Mark all Phase 4 checkboxes done (with file paths).
- Add a "Notes / handoff to P7" block listing:
  - `data-task-started` part is added to `CustomUIDataTypes` and the `data-stream-handler` registers it with `TaskRunsProvider`. P7 must EMIT the part from `app/(chat)/api/chat/route.ts` (inside `createUIMessageStream`).
  - `<TaskRun mode="inline">` is implemented but NOT yet rendered inside chat messages. P7 modifies `components/chat/message.tsx` (or wherever assistant message bodies render) to mount `<TaskRun mode="inline" taskId={...} />` for messages that have a registered task. The hook + provider are ready.
  - Sidebar link is unconditional (not gated on `TASKS_ENABLED`); the page handles disabled-state. P7 may want to gate it once chat-route integration is live.

- [ ] **Step 1: Write HUMAN_TESTS_P4.md**

- [ ] **Step 2: Update PROGRESS.md**

- [ ] **Step 3: Commit**

```bash
git add docs/features/agentic-platform/HUMAN_TESTS_P4.md docs/features/agentic-platform/PROGRESS.md
git commit -m "docs(p4): HUMAN_TESTS_P4 + PROGRESS update + P4→P7 handoff"
```

---

### Task 17: Final verification gate

- [ ] **Step 1: Full unit suite**

```bash
pnpm test:unit
```

Expected: all green; total = baseline + new (≈ 84 + ~30 new).

- [ ] **Step 2: Typecheck**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Build**

```bash
pnpm build
```

- [ ] **Step 4: Playwright suite (Phase 4 specs)**

```bash
pnpm test tests/e2e/tasks-ui.spec.ts tests/e2e/tasks-visual.spec.ts
# Inngest round-trip optional if dev server available
```

- [ ] **Step 5: Hand back to user**

Post a summary: what landed, automated test counts, screenshots reviewed, P4→P7 handoff items. User runs HUMAN_TESTS_P4.md from there.

---

## Self-review notes

- **Spec coverage:** every Components/Tests/Deferrals item in PHASE_4_DESIGN.md maps to a task above.
- **Type consistency:** `TaskRunState` shape is defined once in Task 2 and consumed unchanged in Tasks 4–6.
- **Inline-in-chat rendering** is intentionally deferred to P7 (Task 8 + Task 16 handoff block) — the spec calls this out, the plan reinforces it.
- **EventSource testing without jsdom:** Task 4 extracts the state machine into a pure class so vitest (node env) can drive it. Task 5's React wrapper is verified end-to-end via Playwright (Task 13) instead of unit tests, because the React glue is thin and Playwright catches the integration faithfully.
