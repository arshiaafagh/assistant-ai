import { type NextRequest, NextResponse } from "next/server";
import { auth } from "@/app/(auth)/auth";
import { getTaskById, getTaskEventsSince } from "@/lib/db/queries";
import { TASKS_ENABLED } from "@/lib/feature-flags";
import { subscribeRedisTaskStream } from "@/lib/streaming/channels";
import {
  formatHeartbeat,
  formatSSE,
} from "@/lib/streaming/task-event-format";

export const maxDuration = 300;

const HEARTBEAT_INTERVAL_MS = 15_000;

function resolveSinceSeq(req: Request): number {
  const headerVal = req.headers.get("last-event-id");
  if (headerVal != null && headerVal !== "") {
    const parsed = Number(headerVal);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  const url = new URL(req.url);
  const queryVal = url.searchParams.get("sinceSeq");
  if (queryVal != null && queryVal !== "") {
    const parsed = Number(queryVal);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return 0;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  if (!TASKS_ENABLED) {
    return NextResponse.json({ error: "tasks-disabled" }, { status: 503 });
  }

  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { id: taskId } = await params;
  const task = await getTaskById(taskId);
  if (!task) {
    return NextResponse.json({ error: "not-found" }, { status: 404 });
  }
  if (task.userId !== session.user.id) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const sinceSeq = resolveSinceSeq(request);

  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let aborted = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const abortHandler = () => {
        aborted = true;
        if (heartbeat) clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      request.signal.addEventListener("abort", abortHandler);

      heartbeat = setInterval(() => {
        if (aborted) return;
        try {
          controller.enqueue(encoder.encode(formatHeartbeat()));
        } catch {
          // controller closed
        }
      }, HEARTBEAT_INTERVAL_MS);

      try {
        // 1) Backlog from durable ledger.
        const backlog = await getTaskEventsSince(taskId, sinceSeq);
        let latestSeq = sinceSeq;
        let backlogIsTerminal = false;
        for (const evt of backlog) {
          if (aborted) break;
          controller.enqueue(
            encoder.encode(
              formatSSE({
                id: evt.seq,
                event: evt.kind,
                data: { kind: evt.kind, payload: evt.payload },
              })
            )
          );
          if (evt.seq > latestSeq) latestSeq = evt.seq;
          if (evt.kind === "task-completed" || evt.kind === "task-failed") {
            backlogIsTerminal = true;
          }
        }

        // 2) Live tail from Redis (falls back to DB polling internally).
        // Skip when the backlog already ended in a terminal event — there's
        // nothing further to send and holding the connection wastes resources.
        if (!aborted && !backlogIsTerminal) {
          for await (const evt of subscribeRedisTaskStream(taskId, latestSeq)) {
            if (aborted) break;
            controller.enqueue(
              encoder.encode(
                formatSSE({
                id: evt.seq,
                event: evt.kind,
                data: { kind: evt.kind, payload: evt.payload },
              })
              )
            );
          }
        }
      } catch {
        // Stream failure → close cleanly. Client reconnects via Last-Event-ID.
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        request.signal.removeEventListener("abort", abortHandler);
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
    cancel() {
      aborted = true;
      if (heartbeat) clearInterval(heartbeat);
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
      connection: "keep-alive",
    },
  });
}
