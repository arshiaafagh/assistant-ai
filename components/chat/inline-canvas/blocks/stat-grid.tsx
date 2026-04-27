"use client";

import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import type { CanvasStatItem } from "@/lib/tools/inline-canvas/spec";
import { cn } from "@/lib/utils";

const COL_CLASS: Record<2 | 3 | 4, string> = {
  2: "grid-cols-2",
  3: "grid-cols-2 sm:grid-cols-3",
  4: "grid-cols-2 sm:grid-cols-4",
};

export function StatGrid({
  items,
  columns,
}: {
  items: CanvasStatItem[];
  columns?: 2 | 3 | 4;
}) {
  const cols = columns ?? (Math.min(4, Math.max(2, items.length)) as 2 | 3 | 4);
  return (
    <div className={cn("grid gap-2", COL_CLASS[cols])}>
      {items.map((item) => (
        <StatCell item={item} key={item.label} />
      ))}
    </div>
  );
}

function StatCell({ item }: { item: CanvasStatItem }) {
  return (
    <div className="rounded-[10px] border border-border/60 bg-card/40 px-4 py-3">
      <div className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
        {item.label}
      </div>
      <div className="mt-1 font-medium tabular-nums text-2xl text-foreground">
        {item.value}
      </div>
      {(item.hint || item.trend) && (
        <div className="mt-1 flex items-center gap-1.5 text-muted-foreground text-xs">
          {item.trend && <TrendBadge trend={item.trend} />}
          {item.hint && <span>{item.hint}</span>}
        </div>
      )}
    </div>
  );
}

function TrendBadge({
  trend,
}: {
  trend: NonNullable<CanvasStatItem["trend"]>;
}) {
  const Icon =
    trend.direction === "up"
      ? ArrowUp
      : trend.direction === "down"
        ? ArrowDown
        : Minus;
  const tone =
    trend.direction === "up"
      ? "text-emerald-400"
      : trend.direction === "down"
        ? "text-rose-400"
        : "text-muted-foreground";
  return (
    <span className={cn("inline-flex items-center gap-1 tabular-nums", tone)}>
      <Icon className="size-3" strokeWidth={1.75} />
      {trend.delta}
    </span>
  );
}
