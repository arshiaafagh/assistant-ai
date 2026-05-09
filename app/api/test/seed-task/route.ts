/**
 * Test-only endpoint. Creates a task (and optional task_event rows) for the
 * current authenticated user. Used by Playwright e2e tests that need a
 * deterministic seeded task.
 *
 * Hard-gated: refuses to run in production. Returns 404 if NODE_ENV is
 * "production" so the route is invisible to scanners.
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/app/(auth)/auth";
import {
  appendTaskEvent,
  createTask,
  updateTaskPlan,
  updateTaskStatus,
} from "@/lib/db/queries";

export const maxDuration = 30;

const eventSchema = z.object({
  kind: z.string(),
  payload: z.unknown(),
});

const bodySchema = z.object({
  goal: z.string().min(1),
  status: z
    .enum([
      "pending",
      "planning",
      "awaiting_approval",
      "running",
      "paused",
      "completed",
      "failed",
      "cancelled",
    ])
    .optional(),
  // Plan is opaque to this route — it's stored on the task row as-is.
  plan: z.unknown().optional(),
  events: z.array(eventSchema).optional(),
  costUsdMicros: z.number().optional(),
});

export async function POST(request: NextRequest): Promise<Response> {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "not-found" }, { status: 404 });
  }

  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await request.json());
  } catch (error) {
    return NextResponse.json(
      {
        error: "bad-request",
        message: error instanceof Error ? error.message : String(error),
      },
      { status: 400 }
    );
  }

  const channelId = `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const task = await createTask({
    userId: session.user.id,
    triggerKind: "manual",
    goal: body.goal,
    channelId,
  });

  if (body.plan != null) {
    // updateTaskPlan accepts unknown — drizzle round-trips it as JSON.
    await updateTaskPlan({ id: task.id, plan: body.plan });
  }

  if (body.status && body.status !== "pending") {
    await updateTaskStatus({ id: task.id, status: body.status });
  }

  if (body.events && body.events.length > 0) {
    let seq = 1;
    for (const evt of body.events) {
      await appendTaskEvent({
        taskId: task.id,
        seq: seq++,
        kind: evt.kind,
        payload: evt.payload,
      });
    }
  }

  return NextResponse.json({
    taskId: task.id,
    channelId,
    userId: session.user.id,
  });
}
