import { z } from "zod";

const colorTokenSchema = z
  .enum(["accent", "1", "2", "3", "4", "5", "muted"])
  .describe(
    "Semantic color token. Maps to design-system CSS vars. Never pick raw hex."
  );

const trendSchema = z.object({
  delta: z.string().describe("e.g. '+12%' or '-3 pts'"),
  direction: z.enum(["up", "down", "flat"]),
});

const seriesSchema = z.object({
  name: z.string().min(1),
  data: z.array(z.number()),
  color: colorTokenSchema.optional(),
});

const statItemSchema = z.object({
  label: z.string().min(1),
  value: z.union([z.string(), z.number()]),
  hint: z.string().optional(),
  trend: trendSchema.optional(),
});

const statGridBlock = z.object({
  type: z.literal("stat-grid"),
  columns: z.union([z.literal(2), z.literal(3), z.literal(4)]).optional(),
  items: z.array(statItemSchema).min(1).max(8),
});

const kpiBlock = z.object({
  type: z.literal("kpi"),
  label: z.string().min(1),
  value: z.union([z.string(), z.number()]),
  hint: z.string().optional(),
  trend: trendSchema.optional(),
});

const barChartBlock = z.object({
  type: z.literal("bar-chart"),
  title: z.string().optional(),
  orientation: z.enum(["horizontal", "vertical"]).default("vertical"),
  categories: z.array(z.string()).min(1),
  series: z.array(seriesSchema).min(1).max(5),
  stacked: z.boolean().optional(),
  xLabel: z.string().optional(),
  yLabel: z.string().optional(),
  grid: z.boolean().optional(),
});

const lineChartBlock = z.object({
  type: z.literal("line-chart"),
  title: z.string().optional(),
  xValues: z.array(z.union([z.string(), z.number()])).min(1),
  series: z.array(seriesSchema).min(1).max(5),
  xLabel: z.string().optional(),
  yLabel: z.string().optional(),
  grid: z.boolean().optional(),
});

const areaChartBlock = z.object({
  type: z.literal("area-chart"),
  title: z.string().optional(),
  xValues: z.array(z.union([z.string(), z.number()])).min(1),
  series: z.array(seriesSchema).min(1).max(5),
  xLabel: z.string().optional(),
  yLabel: z.string().optional(),
  stacked: z.boolean().optional(),
});

const pieChartBlock = z.object({
  type: z.literal("pie-chart"),
  title: z.string().optional(),
  donut: z.boolean().optional(),
  segments: z
    .array(
      z.object({
        label: z.string().min(1),
        value: z.number(),
        color: colorTokenSchema.optional(),
      })
    )
    .min(2)
    .max(8),
});

const tableBlock = z.object({
  type: z.literal("table"),
  title: z.string().optional(),
  columns: z
    .array(
      z.object({
        key: z.string().min(1),
        label: z.string().min(1),
        align: z.enum(["left", "right", "center"]).optional(),
      })
    )
    .min(1)
    .max(8),
  rows: z
    .array(z.record(z.union([z.string(), z.number()])))
    .min(1)
    .max(50),
});

const textBlock = z.object({
  type: z.literal("text"),
  level: z.enum(["heading", "subheading", "body", "caption"]),
  content: z.string().min(1),
});

const calloutBlock = z.object({
  type: z.literal("callout"),
  tone: z.enum(["info", "warning", "success", "neutral"]),
  title: z.string().optional(),
  content: z.string().min(1),
});

const dividerBlock = z.object({
  type: z.literal("divider"),
});

export const canvasBlockSchema = z.discriminatedUnion("type", [
  statGridBlock,
  kpiBlock,
  barChartBlock,
  lineChartBlock,
  areaChartBlock,
  pieChartBlock,
  tableBlock,
  textBlock,
  calloutBlock,
  dividerBlock,
]);

export const canvasSpecSchema = z.object({
  title: z
    .string()
    .max(120)
    .optional()
    .describe("Optional canvas title shown above the blocks."),
  subtitle: z.string().max(200).optional(),
  blocks: z
    .array(canvasBlockSchema)
    .min(1)
    .max(12)
    .describe(
      "Ordered list of canvas blocks. Compose stat-grid + chart(s) + optional table + short text/callout for dashboards."
    ),
});

export type CanvasSpec = z.infer<typeof canvasSpecSchema>;
export type CanvasBlock = z.infer<typeof canvasBlockSchema>;
export type CanvasColorToken = z.infer<typeof colorTokenSchema>;
export type CanvasSeries = z.infer<typeof seriesSchema>;
export type CanvasStatItem = z.infer<typeof statItemSchema>;
