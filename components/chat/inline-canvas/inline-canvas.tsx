"use client";

import type { CanvasBlock, CanvasSpec } from "@/lib/tools/inline-canvas/spec";
import { AreaChartBlock } from "./blocks/area-chart";
import { BarChartBlock } from "./blocks/bar-chart";
import { Callout } from "./blocks/callout";
import { Kpi } from "./blocks/kpi";
import { LineChartBlock } from "./blocks/line-chart";
import { PieChartBlock } from "./blocks/pie-chart";
import { StatGrid } from "./blocks/stat-grid";
import { TableBlock } from "./blocks/table";
import { TextBlock } from "./blocks/text";

export function InlineCanvas({ spec }: { spec: CanvasSpec }) {
  return (
    <section
      aria-label={spec.title ?? "Inline canvas"}
      className="w-full max-w-full overflow-hidden rounded-[10px] border border-border/60 bg-card/50 px-4 py-3.5"
    >
      {(spec.title || spec.subtitle) && (
        <header className="mb-3 flex flex-col gap-0.5">
          {spec.title && (
            <h3 className="text-[13px] font-medium text-foreground">
              {spec.title}
            </h3>
          )}
          {spec.subtitle && (
            <p className="text-muted-foreground text-xs">{spec.subtitle}</p>
          )}
        </header>
      )}
      <div className="flex flex-col gap-3">
        {spec.blocks.map((block, i) => (
          <BlockRenderer block={block} key={blockKey(block, i)} />
        ))}
      </div>
    </section>
  );
}

function blockKey(block: CanvasBlock, index: number): string {
  switch (block.type) {
    case "kpi":
      return `kpi-${block.label}-${index}`;
    case "stat-grid":
      return `stat-grid-${block.items.map((it) => it.label).join("|")}-${index}`;
    case "bar-chart":
    case "line-chart":
    case "area-chart":
    case "pie-chart":
    case "table":
      return `${block.type}-${block.title ?? index}-${index}`;
    case "text":
      return `text-${block.level}-${index}`;
    case "callout":
      return `callout-${block.tone}-${index}`;
    case "divider":
      return `divider-${index}`;
    default: {
      const _exhaustive: never = block;
      return _exhaustive;
    }
  }
}

function BlockRenderer({ block }: { block: CanvasBlock }) {
  switch (block.type) {
    case "stat-grid":
      return <StatGrid columns={block.columns} items={block.items} />;
    case "kpi":
      return (
        <Kpi
          hint={block.hint}
          label={block.label}
          trend={block.trend}
          value={block.value}
        />
      );
    case "bar-chart":
      return (
        <BarChartBlock
          categories={block.categories}
          grid={block.grid}
          orientation={block.orientation}
          series={block.series}
          stacked={block.stacked}
          title={block.title}
          xLabel={block.xLabel}
          yLabel={block.yLabel}
        />
      );
    case "line-chart":
      return (
        <LineChartBlock
          grid={block.grid}
          series={block.series}
          title={block.title}
          xLabel={block.xLabel}
          xValues={block.xValues}
          yLabel={block.yLabel}
        />
      );
    case "area-chart":
      return (
        <AreaChartBlock
          series={block.series}
          stacked={block.stacked}
          title={block.title}
          xLabel={block.xLabel}
          xValues={block.xValues}
          yLabel={block.yLabel}
        />
      );
    case "pie-chart":
      return (
        <PieChartBlock
          donut={block.donut}
          segments={block.segments}
          title={block.title}
        />
      );
    case "table":
      return (
        <TableBlock
          columns={block.columns}
          rows={block.rows}
          title={block.title}
        />
      );
    case "text":
      return <TextBlock content={block.content} level={block.level} />;
    case "callout":
      return (
        <Callout
          content={block.content}
          title={block.title}
          tone={block.tone}
        />
      );
    case "divider":
      return <hr className="border-border/50" />;
    default: {
      const _exhaustive: never = block;
      return _exhaustive;
    }
  }
}

export function InlineCanvasSkeleton({ state }: { state: string }) {
  const isStreaming =
    state === "input-streaming" || state === "input-available";
  return (
    <div
      aria-busy={isStreaming}
      className="w-full overflow-hidden rounded-[10px] border border-border/60 bg-card/40 px-4 py-3.5"
    >
      <div className="flex items-center gap-2 text-muted-foreground text-xs">
        <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground/60" />
        {isStreaming ? "Composing canvas" : "Preparing canvas"}
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {[0, 1, 2].map((i) => (
          <div
            className="h-16 rounded-[8px] border border-border/40 bg-muted/20"
            key={i}
          />
        ))}
      </div>
      <div className="mt-3 h-32 rounded-[8px] border border-border/40 bg-muted/10" />
    </div>
  );
}
