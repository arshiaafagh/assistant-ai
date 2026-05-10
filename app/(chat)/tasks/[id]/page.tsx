import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/app/(auth)/auth";
import { TaskRun } from "@/components/chat/task-run";
import type { TaskPlan } from "@/lib/agents/plan-schema";
import { getTaskById } from "@/lib/db/queries";
import { TASKS_ENABLED } from "@/lib/feature-flags";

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
      <main className="mx-auto w-full max-w-3xl px-6 py-14">
        <h1 className="mb-2 text-[22px] font-medium tracking-[-0.015em] text-foreground">
          Task
        </h1>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          The task system is disabled. Set{" "}
          <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[11.5px] text-foreground">
            TASKS_ENABLED=1
          </code>{" "}
          to view tasks.
        </p>
      </main>
    );
  }

  const { id } = await params;
  const task = await getTaskById(id);

  if (!task || task.userId !== session.user.id) {
    notFound();
  }

  return (
    <main
      className="mx-auto w-full max-w-5xl px-6 pb-20 pt-10"
      data-testid="task-detail-page"
    >
      <nav className="mb-8">
        <Link
          className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.08em] text-muted-foreground transition-colors hover:text-foreground"
          href="/tasks"
        >
          <ArrowLeftIcon className="size-3 stroke-[1.5]" />
          Tasks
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
          startedAt: task.startedAt ? new Date(task.startedAt).getTime() : null,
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
