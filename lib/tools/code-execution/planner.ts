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
import {
  CODE_EXECUTION_LIMITS,
  INSTALLABLE_PYTHON_PACKAGES,
  PREINSTALLED_PYTHON_PACKAGES,
} from "./config";

export const codeExecutionOutputFormats: [
  "docx",
  "xlsx",
  "pptx",
  "pdf",
  "csv",
  "json",
  "html",
  "markdown",
  "image",
  "audio",
  "video",
  "archive",
  "text",
  "none",
] = [
  "docx",
  "xlsx",
  "pptx",
  "pdf",
  "csv",
  "json",
  "html",
  "markdown",
  "image",
  "audio",
  "video",
  "archive",
  "text",
  "none",
];

export type CodeExecutionOutputFormat =
  (typeof codeExecutionOutputFormats)[number];

const planSchema = z.object({
  language: z.enum(["bash", "python", "node"]).default("python"),
  code: z.string().min(1).max(CODE_EXECUTION_LIMITS.codeMaxChars),
  requirements: z.array(z.string().min(1).max(64)).max(8).default([]),
  systemPackages: z.array(z.string().min(1).max(64)).max(8).default([]),
  expectedOutputFormat: z.enum(codeExecutionOutputFormats).default("text"),
  requiresFile: z.boolean().default(false),
  fileDecisionReason: z.string().min(1).max(400).default("Not specified."),
  summary: z.string().min(1).max(200),
});

export type CodeExecutionScriptPlan = z.infer<typeof planSchema>;

const PREINSTALLED_IMPORT_NAMES: Record<string, string> = {
  beautifulsoup4: "bs4",
  lxml: "lxml",
  markdown: "markdown",
  matplotlib: "matplotlib",
  numpy: "numpy",
  openpyxl: "openpyxl",
  pandas: "pandas",
  Pillow: "PIL",
  pypdf: "pypdf",
  "python-docx": "docx",
  "python-pptx": "pptx",
  reportlab: "reportlab",
};

const PREINSTALLED_CATALOG_LINES = PREINSTALLED_PYTHON_PACKAGES.map(
  (p) =>
    `- ${p.name} (\`import ${PREINSTALLED_IMPORT_NAMES[p.name] ?? p.name}\`) - ${p.reason}`
).join("\n");

const INSTALLABLE_CATALOG = INSTALLABLE_PYTHON_PACKAGES.join(", ");

const LANGUAGE_SELECTION_GUIDE = `
Language selection rules:
- python: data analysis, document generation (docx, xlsx, pdf, pptx), charts, math, anything needing the Python package catalog below. Default for general tasks.
- bash: system pipelines, media processing (ffmpeg), document conversion (pandoc), image manipulation (ImageMagick/magick), archive operations (zip, tar), JSON wrangling (jq), multi-tool chaining, any task better expressed as shell commands.
- node: JSON/JS transforms, tasks where a Node.js library is the natural fit, lightweight HTTP (if and only if the goal requires pre-install fetching during the allowed network phase — user code itself has no network access).
`;

const LINUX_TOOL_INVENTORY = `
Assumed available Linux binaries (bash/node scripts may use these without declaring them in systemPackages):
- bash, sh, coreutils (ls, cp, mv, mkdir, find, grep, awk, sed, sort, uniq, wc, cut, tr, head, tail, xargs)
- python3, pip3
- curl (only usable during the install phase — deny-all network applies before user code runs)
- zip, unzip, tar, gzip
- jq (for JSON processing)

Binaries that MAY be unavailable on the sandbox image (declare in systemPackages if needed; the runner will surface a clear error if missing):
- ffmpeg (video/audio conversion, trimming, transcoding, thumbnail extraction)
- pandoc (document conversion: Markdown→PDF, DOCX→HTML, any format to any)
- convert / magick (ImageMagick — image resize, crop, compose, format conversion)
- node / npm (JavaScript runtime)
- ghostscript (gs)
- poppler-utils (pdftotext, pdftoppm)
- wkhtmltopdf

Declaring a package in systemPackages is a signal to the operator — v1 does not install them automatically. If a binary is missing, execution will fail with a clear "command not found" message the model can relay.
`;

const SANDBOX_RULES = `
Sandbox rules (all languages):
- Network access is DENY-ALL once user code starts. Do not attempt HTTP requests, DNS lookups, or any outbound connection inside user scripts.
- stdin is closed. Do not use interactive input.
- File collection rule (CRITICAL): every deliverable file MUST be written into the ./outputs/ subdirectory of the working directory. Files written anywhere else (CWD root, /tmp, absolute paths) are NOT collected and the run will fail.
  * For ALL languages: explicitly include "outputs/" in the path you pass to the save/write call. Example: \`doc.save("outputs/report.docx")\`, \`workbook.save("outputs/data.xlsx")\`, \`fig.savefig("outputs/chart.png")\`, \`with open("outputs/file.json", "w") as f:\`.
  * Do NOT rely on any "auto-redirect" — many file libraries (python-docx, openpyxl, python-pptx, reportlab) use zipfile internals that bypass redirection.
  * Run the equivalent of \`mkdir -p outputs\` before writing.
- Print a concise human-readable summary to stdout. If files are generated, list their names exactly as written.
- Do not include markdown fences in the code field.
- Script size limit: ${CODE_EXECUTION_LIMITS.codeMaxChars} characters.
- Comments: omit all obvious, narrating, or section-header comments. Add a comment only when the intent of a line is genuinely non-obvious to a reader who knows the language.
`;

const BASH_RULES = `
Bash-specific rules:
- Start with: #!/usr/bin/env bash
- Use: set -euo pipefail
- ALWAYS run \`mkdir -p outputs\` before writing any file.
- ALWAYS write deliverables as outputs/<filename>. Never write to ./<filename>, /tmp/<filename>, or any other location — those files are not collected.
- Wrap paths containing spaces in quotes.
- Echo the final file path(s) at the end so the user knows what was produced.
- If a required binary is absent, emit a clear error message and exit 1.

Example skeleton:
  #!/usr/bin/env bash
  set -euo pipefail
  mkdir -p outputs
  # ... do work, writing to outputs/file.ext ...
  echo "Wrote outputs/file.ext"
`;

const NODE_RULES = `
Node.js-specific rules:
- Use only built-in Node.js modules (fs, path, crypto, zlib, util, stream, child_process, os, buffer, url, querystring) — no npm packages.
- ALWAYS call fs.mkdirSync('outputs', { recursive: true }) before writing.
- ALWAYS write deliverables to ./outputs/<filename>. Never write to ./<filename>, /tmp/<filename>, or any other location — those files are not collected.
- Do not use require() on third-party modules.
- console.log the final file path(s) at the end.
`;

const PYTHON_RULES = `
Python-specific rules:
- Runtime: Python 3 in a production sandbox.
- subprocess, env access, stdin, and absolute-path reads outside the work dir are blocked.
- ALWAYS create outputs/ first: \`pathlib.Path("outputs").mkdir(exist_ok=True)\` (or \`os.makedirs("outputs", exist_ok=True)\`).
- ALWAYS pass paths that include "outputs/" to save/write methods, for example:
    doc.save("outputs/report.docx")
    workbook.save("outputs/data.xlsx")
    prs.save("outputs/deck.pptx")
    fig.savefig("outputs/chart.png")
    pathlib.Path("outputs/notes.txt").write_text(content)
- Do not rely on any auto-redirect. Always include "outputs/" in the literal path string.
- Always print a concise summary. If files are generated, list them.

Available packages without requirements (pre-installed):
${PREINSTALLED_CATALOG_LINES}

On-demand packages (add to requirements[] only if truly needed):
${INSTALLABLE_CATALOG}

Zero-dependency helper functions exposed as globals:
- create_word_docx(filename: str, text: str, *, title: str = "Document", centered: bool = True) -> str
- create_text_pdf(filename: str, title: str, body: str) -> str
- create_html_file(filename: str, title: str, body_html: str) -> str
- write_text_file(filename: str, content: str) -> str
- write_json_file(filename: str, data) -> str
- write_binary_file(filename: str, data: bytes) -> str
`;

export async function planCodeExecutionScript({
  model,
  outputFormat,
  skills = [],
  task,
}: {
  model: ModelCatalogEntry;
  outputFormat?: CodeExecutionOutputFormat;
  skills?: SelectedToolSkill[];
  task: string;
}): Promise<CodeExecutionScriptPlan> {
  const prompt = `You are planning a single script for a production Linux sandbox. Choose the best language and write complete, runnable code.

User task:
${task}

Requested output format:
${outputFormat ?? "infer from the task"} (hint only)

Applicable tool skills:
${formatToolSkillsForPrompt(skills)}

Skill handling:
- Apply relevant skill guidance where it fits this sandbox.
- Runtime constraints and available packages/helpers below override skill text.
- Do not call skill scripts/assets/references unless explicitly available in this prompt.
${LANGUAGE_SELECTION_GUIDE}
${LINUX_TOOL_INVENTORY}
${SANDBOX_RULES}
${BASH_RULES}
${NODE_RULES}
${PYTHON_RULES}

Return only valid JSON with this exact shape:
{
  "language": "bash" | "python" | "node",
  "code": "complete runnable script source",
  "requirements": [],
  "systemPackages": [],
  "expectedOutputFormat": "${outputFormat ?? "text"}",
  "requiresFile": false,
  "fileDecisionReason": "why this task does or does not need a durable file",
  "summary": "short user-visible step label"
}

Notes:
- requirements[]: Python pip packages only (ignored for bash/node). Use only names from the on-demand allowlist.
- systemPackages[]: Linux binaries required (e.g. ["ffmpeg", "pandoc"]). Declare even if they might be pre-installed.
- For bash: requirements and systemPackages may both be empty if only coreutils/jq/zip/tar are needed.
- For python: systemPackages should be empty unless the task explicitly needs a system binary alongside Python.`;

  const { text } = await generateWithRoutedModel({
    // codeMaxChars is 24k chars (~6-8k tokens for typical code, up to ~9k
    // for very dense code). JSON wrapper + summary + fileDecisionReason adds
    // ~800 tokens. 16,384 gives ~2x headroom over the expected worst case.
    maxTokens: 16_384,
    model,
    prompt,
    temperature: 0,
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(text));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const preview = text.length > 400 ? `${text.slice(0, 400)}…` : text;
    throw new Error(
      `Planner returned invalid JSON (${reason}). This usually means the model response was truncated by maxTokens. Response preview: ${preview}`
    );
  }

  return planSchema.parse(parsed);
}

export function outputFormatRequiresFile(
  outputFormat?: CodeExecutionOutputFormat
) {
  return Boolean(outputFormat && !["none", "text"].includes(outputFormat));
}
