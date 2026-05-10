import Link from "next/link";

export function TaskListEmpty() {
  return (
    <div
      className="flex min-h-[40vh] flex-col items-start justify-center gap-3 py-16"
      data-testid="tasks-empty"
    >
      <h2
        className="text-[34px] italic leading-[1.1] tracking-[-0.02em] text-foreground"
        style={{
          fontFamily: "var(--font-instrument), ui-serif, Georgia, serif",
        }}
      >
        Nothing yet.
      </h2>
      <p className="max-w-md text-[14px] leading-relaxed text-muted-foreground">
        Tasks dispatched from chat appear here as they run.
      </p>
      <Link
        className="mt-2 inline-flex items-center gap-1.5 text-[12px] uppercase tracking-[0.08em] text-foreground transition-colors hover:text-foreground/70"
        href="/"
      >
        Start a task
        <span aria-hidden="true">→</span>
      </Link>
    </div>
  );
}
