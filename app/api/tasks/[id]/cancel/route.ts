import { type NextRequest, NextResponse } from "next/server";
import { auth } from "@/app/(auth)/auth";
import { appendTaskAudit, getTaskById } from "@/lib/db/queries";
import { TASKS_ENABLED } from "@/lib/feature-flags";
import { inngest } from "@/lib/inngest/client";

export const maxDuration = 30;

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  if (!TASKS_ENABLED) {
    return NextResponse.json(
      { error: "tasks-disabled" },
      { status: 503 }
    );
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

  await appendTaskAudit({
    taskId,
    actorUserId: session.user.id,
    kind: "cancel",
    payload: { taskId },
  });

  await inngest.send({
    name: "task.cancel",
    data: { taskId },
  });

  return NextResponse.json({ ok: true });
}
