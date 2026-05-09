import "server-only";

import { z } from "zod";
import {
  extractJsonObject,
  generateWithRoutedModel,
  type ModelCatalogEntry,
} from "@/lib/ai/model-router";
import {
  formatToolSkillsForPrompt,
  type SelectedToolSkill,
} from "@/lib/tools/skills";

const spreadsheetScriptSchema = z.object({
  code: z.string().min(1).max(12_000),
  requirements: z.array(z.string().min(1).max(64)).max(8).default([]),
  expectedOutputFormat: z
    .enum(["markdown", "csv", "xlsx", "json", "image", "canvas", "none"])
    .default("markdown"),
  outputMode: z.enum(["canvas", "file", "stdout"]).default("stdout"),
  requiresFile: z.boolean().default(false),
  fileDecisionReason: z.string().min(1).max(400).default("Not specified."),
  summary: z.string().min(1).max(200),
});

export type SpreadsheetScriptPlan = z.infer<typeof spreadsheetScriptSchema>;

export type SpreadsheetAnalysisFileBrief = {
  filename: string;
  mediaType: string;
  size: number;
};

export async function planSpreadsheetAnalysisScript({
  files,
  goal,
  model,
  outputPreference,
  skills = [],
}: {
  files: SpreadsheetAnalysisFileBrief[];
  goal: string;
  model: ModelCatalogEntry;
  outputPreference: string;
  skills?: SelectedToolSkill[];
}): Promise<SpreadsheetScriptPlan> {
  const prompt = `You are generating a single Python 3 script for a production spreadsheet analysis sandbox.

User goal:
${goal}

Output preference:
${outputPreference} (hint only)

Applicable tool skills:
${formatToolSkillsForPrompt(skills)}

Skill handling:
- Apply relevant skill guidance where it fits this sandbox.
- Runtime constraints and available packages/helpers below override skill text.
- Do not call skill scripts/assets/references unless they are explicitly available in this prompt.

Input files in the current working directory:
${files
  .map(
    (file) =>
      `- ${file.filename} (${file.mediaType}, ${Math.ceil(file.size / 1024)} KiB)`
  )
  .join("\n")}

Runtime:
- Network, subprocess, env access, stdin, and absolute-path reads are blocked.
- Available packages without requirements: pandas, numpy, matplotlib, openpyxl.
- Also available: python-docx, reportlab, pypdf, python-pptx, markdown, beautifulsoup4, lxml, Pillow.
- You may request requirements only from this allowlist if truly needed: scipy, scikit-learn, statsmodels, sympy, networkx, polars, pyarrow, duckdb, xlrd, seaborn, plotly, kaleido, altair, bokeh, pyyaml, python-dateutil, pytz, tabulate.
- Prefer pandas/openpyxl and no extra requirements.

Output modes (pick exactly one and set "outputMode"):

1) "canvas" — STRONGLY PREFERRED for charts, dashboards, KPI summaries, distributions, breakdowns, comparisons, leaderboards, before/after, share-of-total. The script computes the data, then prints a JSON canvas spec to stdout between the markers below. The chat UI renders it as a native interactive canvas — no PNG, no static image. Use this whenever the user asks for a chart, graph, plot, visualization, dashboard, or visual breakdown.

   Required stdout format for canvas mode:
   <one-line plain-text summary the model can read back to the user>
   CANVAS_SPEC_BEGIN
   {...valid JSON conforming to the schema below...}
   CANVAS_SPEC_END

   Canvas spec schema (JSON; all blocks are optional except blocks[]):
   {
     "title": "string, optional, max 120 chars",
     "subtitle": "string, optional, max 200 chars",
     "blocks": [ /* 1 to 12 blocks, in display order */ ]
   }

   Block types (set "type" to one of these strings):
   - {"type": "stat-grid", "columns": 2|3|4 (optional), "items": [{"label": str, "value": str|number, "hint": str (optional), "trend": {"delta": "+12%", "direction": "up"|"down"|"flat"} (optional)}]}  // 1-8 items
   - {"type": "kpi", "label": str, "value": str|number, "hint": str (optional), "trend": {...} (optional)}
   - {"type": "bar-chart", "title": str (optional), "orientation": "horizontal"|"vertical", "categories": [str], "series": [{"name": str, "data": [number], "color": "1"|"2"|"3"|"4"|"5"|"accent"|"muted" (optional)}], "stacked": bool (optional), "xLabel": str (optional), "yLabel": str (optional), "grid": bool (optional)}  // 1-5 series; data length must match categories length
   - {"type": "line-chart", "title": str (optional), "xValues": [str|number], "series": [{"name": str, "data": [number], "color": <token>}], "xLabel": str, "yLabel": str, "grid": bool}  // 1-5 series; data length must match xValues length
   - {"type": "area-chart", "title": str (optional), "xValues": [str|number], "series": [...], "stacked": bool}  // same shape as line-chart
   - {"type": "pie-chart", "title": str (optional), "donut": bool (optional), "segments": [{"label": str, "value": number, "color": <token>}]}  // 2-8 segments
   - {"type": "table", "title": str (optional), "columns": [{"key": str, "label": str, "align": "left"|"right"|"center" (optional)}], "rows": [{<key>: str|number, ...}]}  // 1-8 columns, 1-50 rows; row keys must match column keys
   - {"type": "text", "level": "heading"|"subheading"|"body"|"caption", "content": str}
   - {"type": "callout", "tone": "info"|"warning"|"success"|"neutral", "title": str (optional), "content": str}
   - {"type": "divider"}

   Color tokens are semantic ("1" through "5", "accent", "muted"). NEVER use raw hex.

   Standard dashboard composition: a stat-grid header (totals/highlights), then one or two charts, optional table, optional one-line callout. Keep blocks to 3-6 typically.

   Canvas mode rules:
   - Do NOT save chart.png. Do NOT save any file. The canvas IS the deliverable.
   - Set "requiresFile": false and "expectedOutputFormat": "canvas".
   - The chat UI offers download from the canvas itself.
   - If the spec would exceed limits (more than 5 series, more than 50 rows, etc.), aggregate or top-N the data first.

2) "file" — when the user clearly needs a downloadable artifact: a cleaned spreadsheet, an exported workbook, a PDF report, etc. Save with a stable filename (e.g. "cleaned_data.xlsx", "analysis_report.md"). Print a short stdout summary. Set "requiresFile": true. Do NOT emit canvas markers.

3) "stdout" — when a plain text/markdown answer fully satisfies the goal. No files. Set "requiresFile": false. Do NOT emit canvas markers.

Decision rule:
- If the user asked for a chart, graph, dashboard, visualization, breakdown, distribution, comparison, KPI summary, or "show me / overview of" → use "canvas".
- If the user asked for a downloadable file, cleaned spreadsheet, or export → use "file".
- Otherwise → "stdout".

Script requirements:
- Read the input files by their exact filenames from the current working directory.
- Inspect sheets/columns before analysis.
- Handle CSV, XLS, XLSX, and JSON based on extension/media type.
- Always print at least a concise one-line text summary BEFORE any CANVAS_SPEC_BEGIN marker.
- Do not call undefined helper functions.
- Do not include markdown fences in the script.

Return only valid JSON with this exact shape:
{
  "code": "complete runnable Python source",
  "requirements": [],
  "expectedOutputFormat": "canvas" | "markdown" | "csv" | "xlsx" | "json" | "image" | "none",
  "outputMode": "canvas" | "file" | "stdout",
  "requiresFile": false,
  "fileDecisionReason": "why this task does or does not need a durable file",
  "summary": "short user-visible step label"
}`;

  console.log("[SPREADSHEET_ANALYSIS] planning request", {
    model: model.id,
    provider: model.provider,
    files: files.map((file) => ({
      filename: file.filename,
      mediaType: file.mediaType,
      size: file.size,
    })),
    outputPreference,
  });

  const { text } = await generateWithRoutedModel({
    model,
    prompt,
    maxTokens: 4096,
    temperature: 0,
  });
  const plan = spreadsheetScriptSchema.parse(
    JSON.parse(extractJsonObject(text))
  );

  console.log("[SPREADSHEET_ANALYSIS] planning result", {
    model: model.id,
    provider: model.provider,
    codeChars: plan.code.length,
    requirements: plan.requirements,
    expectedOutputFormat: plan.expectedOutputFormat,
    outputMode: plan.outputMode,
    requiresFile: plan.requiresFile,
    summary: plan.summary,
  });

  return plan;
}
