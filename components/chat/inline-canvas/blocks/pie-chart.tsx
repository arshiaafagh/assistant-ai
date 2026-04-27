"use client";

import {
  Cell,
  Pie,
  ResponsiveContainer,
  PieChart as RPieChart,
  Tooltip,
} from "recharts";
import type { CanvasColorToken } from "@/lib/tools/inline-canvas/spec";
import { resolveColor } from "../color-tokens";
import { CanvasTooltip, ChartTitle } from "./chart-shared";

type Segment = { label: string; value: number; color?: CanvasColorToken };

export function PieChartBlock({
  title,
  segments,
  donut,
}: {
  title?: string;
  segments: Segment[];
  donut?: boolean;
}) {
  const data = segments.map((s, i) => ({
    name: s.label,
    value: s.value,
    color: resolveColor(s.color, i),
  }));

  return (
    <div className="w-full">
      <ChartTitle title={title} />
      <div className="flex items-center gap-4">
        <ResponsiveContainer height={200} width="50%">
          <RPieChart>
            <Pie
              data={data}
              dataKey="value"
              innerRadius={donut ? 50 : 0}
              outerRadius={80}
              paddingAngle={donut ? 2 : 0}
              stroke="var(--background)"
              strokeWidth={2}
            >
              {data.map((entry) => (
                <Cell fill={entry.color} key={entry.name} />
              ))}
            </Pie>
            <Tooltip content={<CanvasTooltip />} />
          </RPieChart>
        </ResponsiveContainer>
        <div className="flex w-1/2 flex-col gap-1.5 text-xs">
          {data.map((d) => (
            <div className="flex items-center gap-2" key={d.name}>
              <span
                aria-hidden="true"
                className="size-2.5 rounded-[2px]"
                style={{ background: d.color }}
              />
              <span className="text-muted-foreground">{d.name}</span>
              <span className="ml-auto tabular-nums text-foreground">
                {d.value}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
