"use client";

export const axisStyle = {
  stroke: "var(--border)",
  fontSize: 11,
  fill: "var(--muted-foreground)",
};

export const tickStyle = {
  fill: "var(--muted-foreground)",
  fontSize: 11,
};

export function ChartTitle({ title }: { title?: string }) {
  if (!title) {
    return null;
  }
  return (
    <div className="px-1 pb-2 text-[13px] font-medium text-foreground">
      {title}
    </div>
  );
}

type TooltipPayloadEntry = {
  name?: string | number;
  value?: string | number;
  color?: string;
};

export function CanvasTooltip(props: {
  active?: boolean;
  payload?: TooltipPayloadEntry[];
  label?: string | number;
}) {
  const { active, payload, label } = props;
  if (!(active && payload?.length)) {
    return null;
  }
  return (
    <div className="rounded-[6px] border border-border/80 bg-card px-2.5 py-1.5 shadow-sm">
      {label !== undefined && (
        <div className="mb-1 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
          {label}
        </div>
      )}
      <div className="flex flex-col gap-0.5">
        {payload.map((p) => (
          <div
            className="flex items-center gap-2 text-xs text-foreground"
            key={String(p.name ?? p.value)}
          >
            <span
              aria-hidden="true"
              className="size-2 rounded-[2px]"
              style={{ background: p.color }}
            />
            <span className="text-muted-foreground">{p.name}</span>
            <span className="ml-auto tabular-nums">{p.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function CanvasLegend({
  series,
}: {
  series: { name: string; color: string }[];
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-1 pb-2 text-muted-foreground text-xs">
      {series.map((s) => (
        <span className="inline-flex items-center gap-1.5" key={s.name}>
          <span
            aria-hidden="true"
            className="size-2.5 rounded-[2px]"
            style={{ background: s.color }}
          />
          {s.name}
        </span>
      ))}
    </div>
  );
}
