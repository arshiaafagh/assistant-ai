import { redirect } from "next/navigation";
import { auth } from "@/app/(auth)/auth";
import { TaskListEmpty } from "@/components/chat/task-list-empty";
import { TaskListRow } from "@/components/chat/task-list-row";
import { listTasksByUser } from "@/lib/db/queries";
import type { Task } from "@/lib/db/schema";
import { TASKS_ENABLED } from "@/lib/feature-flags";

const DAY_MS = 24 * 60 * 60 * 1000;

interface DateGroup {
  label: string;
  tasks: Task[];
}

function startOfDay(d: Date): number {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x.getTime();
}

function groupByDate(tasks: Task[]): DateGroup[] {
  const today = startOfDay(new Date());
  const yesterday = today - DAY_MS;
  const weekAgo = today - 6 * DAY_MS;

  const buckets: Record<string, Task[]> = {
    Today: [],
    Yesterday: [],
    "Earlier this week": [],
    Earlier: [],
  };

  for (const t of tasks) {
    const created = t.createdAt
      ? typeof t.createdAt === "string"
        ? new Date(t.createdAt).getTime()
        : t.createdAt.getTime()
      : 0;
    const day = startOfDay(new Date(created));
    if (day === today) {
      buckets.Today.push(t);
    } else if (day === yesterday) {
      buckets.Yesterday.push(t);
    } else if (day > weekAgo) {
      buckets["Earlier this week"].push(t);
    } else {
      buckets.Earlier.push(t);
    }
  }

  const order = ["Today", "Yesterday", "Earlier this week", "Earlier"];
  return order
    .map((label) => ({ label, tasks: buckets[label] ?? [] }))
    .filter((g) => g.tasks.length > 0);
}

const ACTIVE_STATUSES = new Set<Task["status"]>([
  "pending",
  "planning",
  "running",
  "awaiting_approval",
]);

export default async function TasksPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/login");
  }

  if (!TASKS_ENABLED) {
    return (
      <main
        className="mx-auto w-full max-w-3xl px-6 py-14"
        data-testid="tasks-page"
      >
        <h1 className="mb-2 text-[22px] font-medium tracking-[-0.015em] text-foreground">
          Tasks
        </h1>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          The task system is disabled. Set{" "}
          <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[11.5px] text-foreground">
            TASKS_ENABLED=1
          </code>{" "}
          and restart the server to enable durable tasks.
        </p>
      </main>
    );
  }

  const tasks = await listTasksByUser({
    userId: session.user.id,
    limit: 50,
  });

  const groups = groupByDate(tasks);
  const activeCount = tasks.filter((t) => ACTIVE_STATUSES.has(t.status)).length;

  return (
    <main
      className="mx-auto w-full max-w-3xl px-6 pb-20 pt-12"
      data-testid="tasks-page"
    >
      <header className="mb-10 flex items-baseline justify-between">
        <h1 className="text-[22px] font-medium tracking-[-0.015em] text-foreground">
          Tasks
        </h1>
        <p className="text-[12px] text-muted-foreground tabular-nums">
          {tasks.length === 0
            ? "0 tasks"
            : activeCount > 0
              ? `${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} · ${activeCount} active`
              : `${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}`}
        </p>
      </header>

      {tasks.length === 0 ? (
        <TaskListEmpty />
      ) : (
        <div className="flex flex-col gap-10">
          {groups.map((group) => (
            <section key={group.label}>
              <h2 className="mb-2 text-[10.5px] uppercase tracking-[0.08em] text-muted-foreground">
                {group.label}
              </h2>
              <ul className="flex flex-col divide-y divide-border/60">
                {group.tasks.map((t) => (
                  <TaskListRow key={t.id} task={t} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </main>
  );
}
