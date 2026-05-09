import "server-only";

import { createClient } from "redis";
import { appendTaskEvent, getTaskEventsSince } from "@/lib/db/queries";
import type { TaskEvent } from "@/lib/db/schema";
import { getRedisUrl } from "@/lib/redis/config";

// ─── Types ─────────────────────────────────────────────────────────────────

export type TaskLifecycleEventKind =
  | "task-status"
  | "task-plan"
  | "task-step-started"
  | "task-step-completed"
  | "task-completed"
  | "task-failed";

export interface TaskLifecycleEvent {
  kind: TaskLifecycleEventKind;
  payload: unknown;
}

export type TaskChannelEvent = TaskLifecycleEvent;

// ─── Redis client ──────────────────────────────────────────────────────────

const STREAM_PREFIX = "task:";
const STREAM_MAXLEN = 10_000;
const XREAD_BLOCK_MS = 5000;

let redisClient: ReturnType<typeof createClient> | null = null;

function getRedisClient() {
  const redisUrl = getRedisUrl();
  if (!redisClient && redisUrl) {
    redisClient = createClient({ url: redisUrl });
    redisClient.on("error", () => undefined);
    redisClient.connect().catch(() => {
      redisClient = null;
    });
  }
  return redisClient;
}

function streamKey(taskId: string): string {
  return `${STREAM_PREFIX}${taskId}`;
}

// ─── Publish ──────────────────────────────────────────────────────────────

const nextSeqCache = new Map<string, number>();

function nextSeq(taskId: string): number {
  const current = nextSeqCache.get(taskId) ?? 0;
  const next = current + 1;
  nextSeqCache.set(taskId, next);
  return next;
}

/**
 * Write a task event to both the Redis Stream (live tailing) and the
 * task_event table (durable backlog). DB write is authoritative; Redis
 * write is best-effort.
 */
export async function publishTaskEvent(
  taskId: string,
  evt: TaskChannelEvent
): Promise<void> {
  const seq = nextSeq(taskId);

  // DB write first — this is the source of truth.
  await appendTaskEvent({ taskId, seq, kind: evt.kind, payload: evt.payload });

  // Redis write best-effort — clients use this for live tailing.
  const redis = getRedisClient();
  if (redis?.isReady) {
    try {
      await redis.xAdd(
        streamKey(taskId),
        "*",
        { seq: String(seq), data: JSON.stringify(evt) },
        {
          TRIM: {
            strategy: "MAXLEN",
            strategyModifier: "~",
            threshold: STREAM_MAXLEN,
          },
        }
      );
    } catch {
      // Non-fatal: client falls back to DB backlog on reconnect.
    }
  }
}

// ─── Backlog read ─────────────────────────────────────────────────────────

/**
 * Read all task events with seq > sinceSeq from the durable DB backlog.
 * Used on reconnect to replay missed events.
 */
export function readTaskEventsFromSeq(
  taskId: string,
  sinceSeq: number
): Promise<TaskEvent[]> {
  return getTaskEventsSince(taskId, sinceSeq);
}

// ─── Live tail ────────────────────────────────────────────────────────────

/**
 * Async iterator that yields live task events from the Redis Stream using
 * XREAD BLOCK. Falls back to DB polling if Redis is unavailable.
 * Yields until the task completes (task-completed or task-failed event).
 */
export async function* subscribeRedisTaskStream(
  taskId: string,
  sinceSeq: number
): AsyncGenerator<TaskEvent> {
  const redis = getRedisClient();
  const key = streamKey(taskId);
  let lastId = "0";

  if (!redis?.isReady) {
    yield* dbPollingFallback(taskId, sinceSeq);
    return;
  }

  while (true) {
    // xRead returns an array of stream entries or null when BLOCK times out.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let response: any | null = null;

    try {
      response = await redis.xRead([{ key, id: lastId }], {
        COUNT: 100,
        BLOCK: XREAD_BLOCK_MS,
      });
    } catch {
      yield* dbPollingFallback(taskId, sinceSeq);
      return;
    }

    if (!response) {
      continue;
    }

    // response: Array<{ name: string; messages: Array<{ id: string; message: Record<string, string> }> }>
    const streams = response as Array<{
      name: string;
      messages: Array<{ id: string; message: Record<string, string> }>;
    }>;

    for (const stream of streams) {
      for (const msg of stream.messages) {
        lastId = msg.id;
        const raw = msg.message.data;
        if (!raw) {
          continue;
        }

        let evt: TaskChannelEvent;
        try {
          evt = JSON.parse(raw) as TaskChannelEvent;
        } catch {
          continue;
        }

        const seq = Number(msg.message.seq ?? 0);
        if (seq <= sinceSeq) {
          continue;
        }

        yield {
          id: msg.id,
          taskId,
          seq,
          kind: evt.kind,
          payload: evt.payload,
          createdAt: new Date(),
        } as TaskEvent;

        if (evt.kind === "task-completed" || evt.kind === "task-failed") {
          return;
        }
      }
    }
  }
}

async function* dbPollingFallback(
  taskId: string,
  sinceSeq: number
): AsyncGenerator<TaskEvent> {
  let lastSeq = sinceSeq;
  const POLL_INTERVAL_MS = 2000;
  const MAX_POLLS = 900; // 30 min at 2s interval

  for (let i = 0; i < MAX_POLLS; i++) {
    const events = await getTaskEventsSince(taskId, lastSeq);

    for (const evt of events) {
      lastSeq = evt.seq;
      yield evt;
      if (evt.kind === "task-completed" || evt.kind === "task-failed") {
        return;
      }
    }

    await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}
