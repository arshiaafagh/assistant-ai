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
  "text",
  "none",
];

export type CodeExecutionOutputFormat =
  (typeof codeExecutionOutputFormats)[number];

const planSchema = z.object({
  code: z.string().min(1).max(CODE_EXECUTION_LIMITS.codeMaxChars),
  requirements: z.array(z.string().min(1).max(64)).max(8).default([]),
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
  const prompt = `You are generating a single Python 3 script for a production code-execution sandbox.

User task:
${task}

Requested output format:
${outputFormat ?? "infer from the task"} (hint only)

Applicable tool skills:
${formatToolSkillsForPrompt(skills)}

Skill handling:
- Apply relevant skill guidance where it fits this sandbox.
- Runtime constraints and available packages/helpers below override skill text.
- Do not call skill scripts/assets/references unless they are explicitly available in this prompt.

Runtime:
- Network, subprocess, env access, stdin, and absolute-path reads are blocked.
- If a durable user-facing artifact is needed, write generated files to the current working directory with simple filenames.
- If stdout can fully satisfy the user, do not create files just to create files.
- Always print a concise summary. If files are generated, list them.
- Do not include markdown fences.

Available packages without requirements:
${PREINSTALLED_CATALOG_LINES}

On-demand packages:
- You may request requirements only from this allowlist if truly needed: ${INSTALLABLE_CATALOG}.
- Prefer stdlib and pre-installed packages.

Zero-dependency helper functions exposed as globals:
- create_word_docx(filename: str, text: str, *, title: str = "Document", centered: bool = True) -> str
- create_text_pdf(filename: str, title: str, body: str) -> str
- create_html_file(filename: str, title: str, body_html: str) -> str
- write_text_file(filename: str, content: str) -> str
- write_json_file(filename: str, data) -> str
- write_binary_file(filename: str, data: bytes) -> str

Return only valid JSON with this exact shape:
{
  "code": "complete runnable Python source",
  "requirements": [],
  "expectedOutputFormat": "${outputFormat ?? "text"}",
  "requiresFile": false,
  "fileDecisionReason": "why this task does or does not need a durable file",
  "summary": "short user-visible step label"
}`;

  const text = await generateWithRoutedModel({
    maxTokens: 4096,
    model,
    prompt,
    temperature: 0,
  });

  return planSchema.parse(JSON.parse(extractJsonObject(text)));
}

export function outputFormatRequiresFile(
  outputFormat?: CodeExecutionOutputFormat
) {
  return Boolean(outputFormat && !["none", "text"].includes(outputFormat));
}
