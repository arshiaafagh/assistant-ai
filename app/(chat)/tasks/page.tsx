import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/app/(auth)/auth";
import { Badge } from "@/components/ui/badge";
import { listTasksByUser } from "@/lib/db/queries";
import type { Task } from "@/lib/db/schema";
import { TASKS_ENABLED } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<Task["status"], string> = {
  pending: "Pending",
  planning: "Planning",
  awaiting_approval: "Awaiting approval",
  running: "Running",
  paused: "Paused",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

const STATUS_CLASS: Record<Task["status"], string> = {
  pending: "bg-muted text-muted-foreground",
  planning: "bg-blue-500/15 text-blue-600 dark:text-blue-400",
  awaiting_approval: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  running: "bg-blue-500/15 text-blue-600 dark:text-blue-400",
  paused: "bg-muted text-muted-foreground",
  completed: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  failed: "bg-rose-500/15 text-rose-700 dark:text-rose-400",
  cancelled: "bg-rose-500/15 text-rose-700 dark:text-rose-400",
};

function formatRelative(d: Date | string | null): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatCost(micros: number | null | undefined): string {
  if (!micros) return "$0.00";
  return `$${(micros / 1_000_000).toFixed(4)}`;
}

export default async function TasksPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/login");
  }

  if (!TASKS_ENABLED) {
    return (
      <main className="mx-auto w-full max-w-4xl px-6 py-10">
        <h1 className="mb-4 font-semibold text-2xl">Tasks</h1>
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
          The task system is currently disabled. Set{" "}
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
            TASKS_ENABLED=1
          </code>{" "}
          and restart the server to enable durable tasks.
        </div>
      </main>
    );
  }

  const tasks = await listTasksByUser({
    userId: session.user.id,
    limit: 50,
  });

  return (
    <main
      className="mx-auto w-full max-w-4xl px-6 py-10"
      data-testid="tasks-page"
    >
      <header className="mb-6 flex items-baseline justify-between">
        <h1 className="font-semibold text-2xl">Tasks</h1>
        <span className="text-muted-foreground text-sm">
          {tasks.length} {tasks.length === 1 ? "task" : "tasks"}
        </span>
      </header>

      {tasks.length === 0 ? (
        <div
          className="rounded-lg border border-dashed bg-muted/20 p-8 text-center text-muted-foreground text-sm"
          data-testid="tasks-empty"
        >
          No tasks yet. Tasks created from chat will appear here.
        </div>
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {tasks.map((t) => (
            <li key={t.id} data-testid={`task-row-${t.id}`}>
              <Link
                className="flex flex-col gap-2 px-4 py-3 transition-colors hover:bg-muted/40"
                href={`/tasks/${t.id}`}
              >
                <div className="flex items-center gap-2">
                  <Badge
                    className={`rounded-full font-medium text-[11px] uppercase tracking-wide ${STATUS_CLASS[t.status]}`}
                    variant="outline"
                  >
                    {STATUS_LABEL[t.status] ?? t.status}
                  </Badge>
                  <span className="ml-auto text-muted-foreground text-xs">
                    {formatRelative(t.createdAt)}
                  </span>
                </div>
                <p className="line-clamp-2 text-foreground text-sm" title={t.goal}>
                  {t.goal}
                </p>
                <div className="flex items-center gap-3 text-muted-foreground text-xs">
                  <span>cost: {formatCost(t.costUsdMicros)}</span>
                  <span>tokens in: {t.tokensInput ?? 0}</span>
                  <span>tokens out: {t.tokensOutput ?? 0}</span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
