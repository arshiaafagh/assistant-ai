"use client";

import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import type { CanvasStatItem } from "@/lib/tools/inline-canvas/spec";
import { cn } from "@/lib/utils";

export function Kpi({
  label,
  value,
  hint,
  trend,
}: {
  label: string;
  value: string | number;
  hint?: string;
  trend?: CanvasStatItem["trend"];
}) {
  const Icon =
    trend?.direction === "up"
      ? ArrowUp
      : trend?.direction === "down"
        ? ArrowDown
        : Minus;
  const tone =
    trend?.direction === "up"
      ? "text-emerald-400"
      : trend?.direction === "down"
        ? "text-rose-400"
        : "text-muted-foreground";
  return (
    <div className="rounded-[10px] border border-border/60 bg-card/40 px-5 py-4">
      <div className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
        {label}
      </div>
      <div className="mt-1.5 font-medium tabular-nums text-4xl text-foreground">
        {value}
      </div>
      {(hint || trend) && (
        <div className="mt-2 flex items-center gap-2 text-muted-foreground text-xs">
          {trend && (
            <span
              className={cn(
                "inline-flex items-center gap-1 tabular-nums",
                tone
              )}
            >
              <Icon className="size-3" strokeWidth={1.75} />
              {trend.delta}
            </span>
          )}
          {hint && <span>{hint}</span>}
        </div>
      )}
    </div>
  );
}
