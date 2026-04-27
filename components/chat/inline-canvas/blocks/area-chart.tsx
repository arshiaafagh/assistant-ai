"use client";

import {
  Area,
  CartesianGrid,
  AreaChart as RAreaChart,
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

export function AreaChartBlock({
  title,
  xValues,
  series,
  xLabel,
  yLabel,
  stacked,
}: {
  title?: string;
  xValues: (string | number)[];
  series: CanvasSeries[];
  xLabel?: string;
  yLabel?: string;
  stacked?: boolean;
}) {
  const data = xValues.map((x, i) => {
    const row: Record<string, string | number> = { __x: x };
    for (const s of series) {
      row[s.name] = s.data[i] ?? 0;
    }
    return row;
  });

  const seriesWithColors = series.map((s, i) => ({
    ...s,
    color: resolveColor(s.color, i),
  }));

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
      <ResponsiveContainer height={220} width="100%">
        <RAreaChart
          data={data}
          margin={{ top: 8, right: 12, bottom: xLabel ? 24 : 4, left: 4 }}
        >
          <defs>
            {seriesWithColors.map((s) => (
              <linearGradient
                id={`canvas-area-${s.name}`}
                key={s.name}
                x1="0"
                x2="0"
                y1="0"
                y2="1"
              >
                <stop offset="0%" stopColor={s.color} stopOpacity={0.45} />
                <stop offset="100%" stopColor={s.color} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid
            stroke="var(--border)"
            strokeDasharray="2 4"
            vertical={false}
          />
          <XAxis
            axisLine={false}
            dataKey="__x"
            tick={tickStyle}
            tickLine={false}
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
          />
          <Tooltip content={<CanvasTooltip />} />
          {seriesWithColors.map((s) => (
            <Area
              dataKey={s.name}
              fill={`url(#canvas-area-${s.name})`}
              key={s.name}
              stackId={stacked ? "a" : undefined}
              stroke={s.color}
              strokeWidth={2}
              type="monotone"
            />
          ))}
        </RAreaChart>
      </ResponsiveContainer>
    </div>
  );
}
