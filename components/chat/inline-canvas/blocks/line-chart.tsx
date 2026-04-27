"use client";

import {
  CartesianGrid,
  Line,
  ResponsiveContainer,
  LineChart as RLineChart,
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

export function LineChartBlock({
  title,
  xValues,
  series,
  xLabel,
  yLabel,
  grid,
}: {
  title?: string;
  xValues: (string | number)[];
  series: CanvasSeries[];
  xLabel?: string;
  yLabel?: string;
  grid?: boolean;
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
        <RLineChart
          data={data}
          margin={{ top: 8, right: 12, bottom: xLabel ? 24 : 4, left: 4 }}
        >
          {(grid ?? true) && (
            <CartesianGrid
              stroke="var(--border)"
              strokeDasharray="2 4"
              vertical={false}
            />
          )}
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
            <Line
              activeDot={{ r: 4, strokeWidth: 0 }}
              dataKey={s.name}
              dot={false}
              key={s.name}
              stroke={s.color}
              strokeWidth={2}
              type="monotone"
            />
          ))}
        </RLineChart>
      </ResponsiveContainer>
    </div>
  );
}
