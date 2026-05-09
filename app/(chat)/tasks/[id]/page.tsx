import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/app/(auth)/auth";
import { TaskRun } from "@/components/chat/task-run";
import type { TaskPlan } from "@/lib/agents/plan-schema";
import { getTaskById } from "@/lib/db/queries";
import { TASKS_ENABLED } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default async function TaskDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/login");
  }

  if (!TASKS_ENABLED) {
    return (
      <main className="mx-auto w-full max-w-4xl px-6 py-10">
        <h1 className="mb-4 font-semibold text-2xl">Task</h1>
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
          The task system is currently disabled. Set{" "}
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
            TASKS_ENABLED=1
          </code>{" "}
          to view tasks.
        </div>
      </main>
    );
  }

  const { id } = await params;
  const task = await getTaskById(id);

  // Use notFound for both missing and unauthorized to avoid leaking existence.
  if (!task || task.userId !== session.user.id) {
    notFound();
  }

  return (
    <main
      className="mx-auto w-full max-w-4xl px-6 py-8"
      data-testid="task-detail-page"
    >
      <nav className="mb-4 text-muted-foreground text-sm">
        <Link className="hover:underline" href="/tasks">
          ← Tasks
        </Link>
      </nav>
      <TaskRun
        initial={{
          taskId: task.id,
          goal: task.goal,
          status: task.status,
          plan: (task.plan as TaskPlan | null) ?? null,
          costUsdMicros: task.costUsdMicros ?? 0,
          tokensInput: task.tokensInput ?? 0,
          tokensOutput: task.tokensOutput ?? 0,
          startedAt: task.startedAt
            ? new Date(task.startedAt).getTime()
            : null,
          completedAt: task.completedAt
            ? new Date(task.completedAt).getTime()
            : null,
        }}
        mode="page"
        taskId={task.id}
      />
    </main>
  );
}
