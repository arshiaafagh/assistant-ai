---
name: frontend-design
description: "Use this skill for code-execution and spreadsheet-analysis when the requested output should be visually polished: native canvas dashboards, HTML reports/pages, SVG/PNG charts, PDFs, PowerPoint decks, posters, styled tables, or presentation-ready artifacts. For spreadsheet-analysis chart/dashboard goals, prefer canvas mode (native interactive UI). Apply Python-sandbox constraints for static artifacts; do not generate React/Vue apps or rely on browser-only tooling."
license: Complete terms in LICENSE.txt
applies_to:
  tools: [code-execution, spreadsheet-analysis]
  default_for_tools: [spreadsheet-analysis]
  output_formats: [canvas, html, image, pdf, pptx, markdown]
  match_regex: "\\b(visual|visually|beautiful|polished|appealing|designed|design|styled|style|dashboard|poster|one[- ]pager|presentation|deck|slide|report|chart|graph|plot|infographic|overview|breakdown|distribution|html|webpage|landing page|layout|typography|theme)\\b"
---

# Visual Artifact Design

## Canvas Mode (preferred for spreadsheet-analysis charts and dashboards)

When the user asks for a chart, graph, plot, dashboard, KPI summary, distribution, breakdown, comparison, leaderboard, or "quick overview" of uploaded data, set `outputMode: "canvas"` and emit a native canvas spec. The chat UI renders it inline using the same design system as the rest of the app — no PNG, no foreign-looking artifact. The user can still download it as an image from the canvas itself.

In Python, after computing the data, print the spec between markers exactly:

\`\`\`
<one-line plain-text summary>
CANVAS_SPEC_BEGIN
{ ... json spec ... }
CANVAS_SPEC_END
\`\`\`

Standard composition for a dashboard:
1. A `stat-grid` header (2-4 KPI items: total, top category, runner-up, etc.).
2. One primary chart (`bar-chart` for categorical breakdowns, `line-chart`/`area-chart` for time series, `pie-chart` only when share-of-whole is the point and segments are 2-8).
3. Optional `table` (top-N only, ≤20 rows) or `callout` for one notable insight.
4. Keep total blocks 3-6.

Color tokens are semantic: `"1"` through `"5"`, `"accent"` (use sparingly, for the single most important value), `"muted"`. Never use raw hex.

Bar-chart guidance:
- Sort categories descending by value; truncate the long tail to the top 10-12 with an "Other" bucket if needed.
- Use `orientation: "horizontal"` when category labels are long.
- Use `"accent"` for the leading category, `"1"` for the rest, when you want to highlight the leader.

When NOT to use canvas mode:
- The user explicitly asked for a downloadable file (use `outputMode: "file"`).
- The answer is a single number or short prose (use `outputMode: "stdout"`).

## File Output Mode (HTML, PDF, PPTX, charts, styled spreadsheets)

The rest of this skill applies when `outputMode: "file"` (or `code-execution` with a file-shaped output). Make generated artifacts feel intentionally designed rather than default or generic. It applies to static artifacts created by Python in the current sandbox: HTML, SVG, PNG charts, PDFs, PowerPoint decks, Markdown reports, and styled spreadsheets.

## Current Tool Constraints

- The tool generates and runs one Python script.
- Network, subprocess, stdin, environment access, and absolute-path reads are blocked.
- Do not use npm, browser build tools, React, Vue, external fonts, remote images, CDNs, or skill-local assets.
- Prefer pre-installed Python packages: matplotlib, Pillow, reportlab, python-pptx, markdown, beautifulsoup4, lxml, pandas, openpyxl.
- Optional visualization packages must come from the allowlist and should be requested only when they materially improve the artifact.
- Static HTML is allowed. Put all CSS inline in the generated file.

## Design Direction

Before generating an artifact, choose a clear visual direction that fits the user's task and audience. Examples:

- Executive report: restrained, editorial, high contrast, dense but readable.
- Data dashboard: utilitarian, crisp hierarchy, compact summaries, clear chart labels.
- Poster or one-pager: bold typographic scale, distinctive palette, strong focal point.
- Educational handout: friendly structure, generous spacing, explicit section rhythm.
- Financial or operational workbook: quiet professional styling, strong alignment, familiar formatting.

Avoid generic defaults:

- Do not rely on unstyled matplotlib defaults when the user asked for a polished chart.
- Avoid purple gradient SaaS cliches, random glassmorphism, and decorative effects unrelated to the content.
- Do not use large decorative layouts when the artifact needs scanning, comparison, or repeated use.

## Typography and Layout

- Use available system-safe fonts only. Prefer specific fallback stacks in HTML/CSS, for example `Georgia, Cambria, serif` for editorial reports or `Aptos, Calibri, Arial, sans-serif` for business artifacts.
- Establish a hierarchy: title, subtitle/context, key metrics or summary, body sections, notes/sources.
- Use consistent spacing, alignment, and section rhythm.
- Keep text inside its containers. Avoid tiny text in charts and tables.
- For dense tables, use zebra rows, clear headers, number alignment, and restrained borders.

## Color

- Pick a small, intentional palette with one accent color and neutral support colors.
- Ensure sufficient contrast for labels, tables, and chart annotations.
- Use color to encode meaning, not just decoration.
- For business artifacts, prefer restrained palettes with one clear highlight color.

## Charts and Images

When creating charts:

- Use matplotlib with explicit figure size, DPI, colors, labels, title, legend, grid, and tight layout.
- Label axes and units.
- Use direct annotations for the most important points when helpful.
- Sort categories or limit to the most relevant values if the chart would otherwise be unreadable.
- Save charts as `chart.png` or a clear simple filename.

For PNG/SVG style outputs:

- Prefer clean composition over dense decoration.
- Use transparent or intentional backgrounds based on the user request.
- Keep generated files under the output size limits.

## HTML Reports

When creating HTML:

- Generate one self-contained `.html` file with inline CSS.
- Use semantic structure: `main`, `section`, `table`, `figure`, `figcaption` where helpful.
- Include responsive CSS for narrow screens.
- If embedding charts, use local generated image references only when the file exposure flow will include both files; otherwise use inline SVG or an HTML-native table/summary.
- Do not reference remote scripts, CSS, fonts, or images.

## PDFs and Decks

For PDFs:

- Use reportlab for controlled layout.
- Use clear title pages, section headers, spacing, and page numbers for multi-page outputs.
- Keep tables readable; split large tables across pages.

For PowerPoint:

- Use python-pptx with consistent slide margins, typography, and palette.
- Prefer a concise title, one main visual or table per slide, and a short takeaway.
- Use speaker-note-like detail in stdout only if the deck itself should stay clean.

## Spreadsheet Styling

For spreadsheet outputs:

- Preserve existing templates when editing user workbooks.
- Use professional fonts, clear headers, frozen panes, sensible column widths, number formats, and restrained fills.
- For dashboards or summaries, create a top summary area and keep raw/cleaned data in separate sheets when useful.
