"use client";

import {
  Bar,
  CartesianGrid,
  BarChart as RBarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { CanvasSeries } from "@/lib/tools/inline-canvas/spec";
import { resolveColor } from "../color-tokens";
import {
  CanvasLegend,
  CanvasTooltip,
  ChartTitle,
  tickStyle,
} from "./chart-shared";

export function BarChartBlock({
  title,
  orientation,
  categories,
  series,
  stacked,
  xLabel,
  yLabel,
  grid,
}: {
  title?: string;
  orientation: "horizontal" | "vertical";
  categories: string[];
  series: CanvasSeries[];
  stacked?: boolean;
  xLabel?: string;
  yLabel?: string;
  grid?: boolean;
}) {
  const data = categories.map((cat, i) => {
    const row: Record<string, string | number> = { __cat: cat };
    for (const s of series) {
      row[s.name] = s.data[i] ?? 0;
    }
    return row;
  });

  const seriesWithColors = series.map((s, i) => ({
    ...s,
    color: resolveColor(s.color, i),
  }));

  const horizontal = orientation === "horizontal";
  const height = Math.max(160, horizontal ? categories.length * 32 + 40 : 220);

  return (
    <div className="w-full">
      <ChartTitle title={title} />
      {series.length > 1 && (
        <CanvasLegend
          series={seriesWithColors.map((s) => ({
            name: s.name,
            color: s.color,
          }))}
        />
      )}
      <ResponsiveContainer height={height} width="100%">
        <RBarChart
          data={data}
          layout={horizontal ? "vertical" : "horizontal"}
          margin={{ top: 4, right: 12, bottom: xLabel ? 24 : 4, left: 4 }}
        >
          {grid && (
            <CartesianGrid
              horizontal={!horizontal}
              stroke="var(--border)"
              strokeDasharray="2 4"
              vertical={horizontal}
            />
          )}
          {horizontal ? (
            <>
              <XAxis
                axisLine={false}
                label={
                  xLabel
                    ? { value: xLabel, position: "bottom", style: tickStyle }
                    : undefined
                }
                tick={tickStyle}
                tickLine={false}
                type="number"
              />
              <YAxis
                axisLine={false}
                dataKey="__cat"
                tick={tickStyle}
                tickLine={false}
                type="category"
                width={Math.min(160, longestLabel(categories) * 7 + 16)}
              />
            </>
          ) : (
            <>
              <XAxis
                axisLine={false}
                dataKey="__cat"
                tick={tickStyle}
                tickLine={false}
                type="category"
              />
              <YAxis
                axisLine={false}
                label={
                  yLabel
                    ? {
                        value: yLabel,
                        angle: -90,
                        position: "insideLeft",
                        style: tickStyle,
                      }
                    : undefined
                }
                tick={tickStyle}
                tickLine={false}
                type="number"
              />
            </>
          )}
          <Tooltip
            content={<CanvasTooltip />}
            cursor={{ fill: "var(--muted)", opacity: 0.4 }}
          />
          {seriesWithColors.map((s) => (
            <Bar
              dataKey={s.name}
              fill={s.color}
              key={s.name}
              radius={horizontal ? [0, 3, 3, 0] : [3, 3, 0, 0]}
              stackId={stacked ? "a" : undefined}
            />
          ))}
        </RBarChart>
      </ResponsiveContainer>
    </div>
  );
}

function longestLabel(labels: string[]): number {
  return labels.reduce((max, s) => Math.max(max, s.length), 0);
}
