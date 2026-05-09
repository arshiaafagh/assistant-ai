# Phase 4 — Human Test Plan

These are the manual verifications you run after my automated suite (121 unit tests + typecheck + build) is green and the Phase 4 code is merged. Each test exercises something that needs a real browser, real network, or real Inngest worker.

---

## Setup

```bash
# Worktree:
cd .claude/worktrees/magical-khayyam-6b2d5d

# Required env in .env.local (already set if you ran HUMAN_TESTS_P3):
#   POSTGRES_URL                (already set)
#   AI_GATEWAY_API_KEY          (already set)
#   TASKS_ENABLED=1
#   INNGEST_EVENT_KEY=dev
#   INNGEST_SIGNING_KEY=dev
#   REDIS_URL=                  (Upstash rediss:// URL; task streaming falls back to DB polling if absent)

# Two terminals:
# 1) Inngest dev server
pnpm inngest:dev

# 2) Next.js dev server
pnpm dev
```

Log in (or land as guest) by visiting `http://localhost:3000/`. The sidebar should now show a **Tasks** entry — that's the new P4 nav.

---

## A. Empty state on /tasks

1. Visit `http://localhost:3000/tasks`.
2. **Expected:** "No tasks yet. Tasks created from chat will appear here."
3. The sidebar **Tasks** link is highlighted (or at least functional).

---

## B. Real chat-flow ack

> **DEFERRED TO P7.** P4 ships the data-stream-handler, the `data-task-started` part type, and the inline `<TaskRun mode="inline">` component, but the chat route (`app/(chat)/api/chat/route.ts`) does not yet emit the part. P7 wires `maybeOrchestrate` and emits. Once P7 lands, this test moves to `HUMAN_TESTS_P7.md`. Skip for now.

---

## C. Live task progress on /tasks/[id]

In Inngest dev + Next dev:

```bash
pnpm tsx scripts/dev/seed-task.ts "Find 3 recent arXiv papers about state-space LLMs and summarize them in one paragraph."
```

Capture the printed `taskId` and immediately open `http://localhost:3000/tasks/<TASK_ID>`.

**Expected:**
1. Page loads with status pill "Pending" or "Planning".
2. Stream connection dot turns green ("Live").
3. As `runTask` plans → executes → completes, the DAG fills out: each generation appears as a row, each step flips from `pending` → `running` (spinner) → `done` (check) live. Final result block appears at the bottom with the paragraph.
4. Cost + tokens + duration in the header tick up over time.
5. No browser console errors.

**Pass criteria:** end state shows status "Completed", DAG fully green, final result is a coherent paragraph.

---

## D. Approval gate UX (the marquee P4 flow)

Seed a task that has a Tier-3 web-automation node so the planner auto-injects a gate:

```bash
pnpm tsx scripts/dev/seed-task.ts "Open https://example.com and tell me the H1 text."
```

Open `/tasks/<TASK_ID>`.

**Expected:**
1. Status flips to **Awaiting approval**.
2. Yellow approval card renders with the gate's tier ("browser-use"), rationale, and the summary of what's about to happen.
3. **Approve** and **Deny** buttons are visible.
4. Click **Approve** — button shows "Approving…", then the next `task-status running` event arrives and the card disappears, status flips to "Running", task continues to completion.

**Audit check** (in another terminal):
```bash
psql "$POSTGRES_URL" -c 'select kind, "actorUserId" from task_audit where "taskId" = '"'<TASK_ID>'"';'
```
Should show an `approve` row with your user id.

---

## E. Approval deny path

Re-seed the same browser-use task. Open `/tasks/<TASK_ID>`. Wait for the approval card. Click **Deny**.

**Expected:**
1. Status flips to **Cancelled** (red pill).
2. Failure block at bottom with text "denied".
3. `task_audit` shows a `deny` row.
4. Stream closes cleanly (the connection dot will turn yellow/red as the SSE finishes; that's fine — terminal events short-circuit live-tail).

---

## F. Cancel mid-flight

Seed a long task:
```bash
pnpm tsx scripts/dev/seed-task.ts "Search the web for 5 different topics in parallel and summarize each."
```

Open `/tasks/<TASK_ID>`. Once status hits "Running", click the **Cancel** button.

**Expected:**
1. Within ≤300s the status flips to **Cancelled**.
2. In-flight steps mark `failed` or `cancelled`; downstream steps render `cancelled` (greyed out).
3. `task_audit` shows a `cancel` row.

---

## G. Resumability — close laptop and come back

1. Seed a task with the planner so it produces a multi-node plan.
2. Open `/tasks/<TASK_ID>` — confirm live updates.
3. Close the browser tab while it's still running.
4. Wait 30s.
5. Reopen `/tasks/<TASK_ID>` in a fresh tab.

**Expected:**
- Page hydrates from the database with whatever state was true at navigation time.
- The SSE stream reconnects (no `?sinceSeq` on first connect, so backlog flush replays the entire history).
- No duplicate steps/events render.
- If the task is still in flight, status updates resume live.

Bonus: try doing this on a different device on the same network, with the same auth cookie. The state should match.

---

## H. Reconnect after stream drop

1. Seed a long task. Open `/tasks/<TASK_ID>`.
2. While status is "Running", open browser DevTools → Application → Storage → kill the connection by switching the network throttle to "Offline" for ~10s, then back to "Online".

**Expected:**
1. Connection dot turns yellow ("Reconnecting…").
2. After backoff (≤4s), the dot returns to green and the stream catches up — any events that fired during the offline window are replayed.
3. No duplicate UI rows.

---

## I. Inngest restart — replay safety from the UI side

1. Seed a task. Open `/tasks/<TASK_ID>` — confirm the DAG is rendering.
2. **Kill** the Inngest dev server (`Ctrl-C` in the `pnpm inngest:dev` terminal).
3. Wait 5s. Restart it.

**Expected:**
1. Page keeps showing the existing DAG.
2. When Inngest re-delivers the run, completed steps DO NOT re-flicker through `pending → running → done`. They stay `done`.
3. The reducer's seq idempotence handles any duplicate frames silently.

---

## J. Two tabs on the same task

1. Seed a task. Open `/tasks/<TASK_ID>` in tab A and tab B simultaneously.
2. Watch both update.

**Expected:** both tabs show identical DAG state and final result. The provider is global per page so state is shared, but each tab has its own EventSource.

---

## K. Mobile / responsive sanity

Open `/tasks` and `/tasks/<TASK_ID>` on a phone or in DevTools' device emulator (e.g. iPhone 14).

**Expected:**
1. List page table reflows; all status pills + goals readable.
2. Detail page header wraps cleanly; DAG generations stack vertically (siblings stack on mobile).
3. Approve/Deny/Cancel buttons remain tap-targetable.

---

## L. /tasks/[id] for a missing task

Visit `/tasks/00000000-0000-0000-0000-000000000000`.

**Expected:** Next.js `notFound()` — the standard 404 page. **Not** a 500. **Not** a "task ownership leaked" message.

---

## M. /tasks/[id] for a task owned by someone else

```bash
# Find a task id you don't own:
psql "$POSTGRES_URL" -c 'select id, "userId" from task limit 5;'
```

Visit `/tasks/<some-other-users-task-id>`.

**Expected:** same 404 — we use `notFound()` to avoid leaking task existence across users.

---

## What automation already covers (skip these)

- SSE wire format round-trip (`tests/unit/task-event-format.test.ts`)
- Task-runs reducer (every event kind, idempotence on duplicate seq, out-of-order drops, terminal mapping) (`tests/unit/task-runs-reducer.test.ts`)
- Stream endpoint auth (401/403/404/503), backlog flush, header-vs-query precedence (`tests/unit/stream-route.test.ts`)
- TaskStreamClient: open/message/error/reconnect/maxAttempts/retry()/initialSeq (`tests/unit/task-stream-client.test.ts`)
- TypeScript: clean
- `pnpm build`: clean

---

## After verification

If A and C–M pass, mark Phase 4 verification items complete in `PROGRESS.md`. B remains deferred to P7.

If anything fails, capture: task id, browser console log, `task_event` rows for that task (`select seq, kind, payload from task_event where "taskId" = '<TASK_ID>' order by seq;`), and the failing UI screenshot.

---

## Optional: run my Playwright suite

The Playwright spec at `tests/e2e/tasks-ui.test.ts` covers tests A, C, D, and the seeded-list flow with the test-only POST `/api/test/seed-task` endpoint. To run:

```bash
# In one terminal:
pnpm dev
# Wait for "Ready in …", then:
pnpm exec playwright test tests/e2e/tasks-ui.test.ts --workers=1 --project=e2e
```

A single spot-checked test passed in 2.1s during development; the full suite was not run end-to-end before handoff. If something fails, the trace files in `test-results/` show exactly what happened.
