import { canvasSpecSchema } from "../inline-canvas/spec";
import type { Tool } from "../types";

// Inline visual canvas. The chat model produces a Zod-validated canvas spec
// directly as tool input — one round-trip, fully provider-agnostic. The
// execute() validates and returns the spec; the chat UI renders it inline.
export const renderCanvasTool: Tool<typeof canvasSpecSchema> = {
  id: "render-canvas",
  name: "Inline canvas",
  description:
    "Render an inline visual canvas (stat cards, charts, tables, callouts) in place of a plain text answer.",
  whenToUse:
    "Use when the answer is multi-metric, comparative, or a numerical breakdown that scans better visually than as a paragraph: dashboards, KPI summaries, distribution/share, trends over time, before/after, leaderboards, segment breakdowns. Skip for short factual answers, instructions, or open-ended discussion. Compose blocks: a stat-grid header + one or two charts + optional table is the standard dashboard. Pair the canvas with one or two sentences of analysis in chat — never repeat the numbers in prose.",
  category: "data",
  tier: "hand-authored",
  inputSchema: canvasSpecSchema,
  execute: (spec, ctx) =>
    ctx.step({ id: "render", title: "Rendering canvas" }, async () => ({
      spec,
    })),
};
