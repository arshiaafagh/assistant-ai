import "server-only";

import { z } from "zod";
import { storeGeneratedFiles } from "../code-execution/blob-storage";
import {
  CODE_EXECUTION_LIMITS,
  PREINSTALLED_PYTHON_PACKAGES,
  validatePackageName,
} from "../code-execution/config";
import { getCodeRunner } from "../code-execution/python-runner";
import { acquireSlot, checkDailyQuota } from "../code-execution/quota";
import type { Skill } from "../types";

const outputFormats: [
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

// Pip distribution name → Python import name. Surfaced to the model so it
// writes correct imports the first time (e.g. python-docx is `import docx`,
// Pillow is `from PIL import ...`). Keep in sync with sandbox-runner.ts.
const PREINSTALLED_IMPORT_NAMES: Record<string, string> = {
  numpy: "numpy",
  pandas: "pandas",
  matplotlib: "matplotlib",
  Pillow: "PIL",
  "python-docx": "docx",
  openpyxl: "openpyxl",
  reportlab: "reportlab",
  pypdf: "pypdf",
  "python-pptx": "pptx",
  markdown: "markdown",
  beautifulsoup4: "bs4",
  lxml: "lxml",
};

const PREINSTALLED_CATALOG_LINES = PREINSTALLED_PYTHON_PACKAGES.map(
  (p) =>
    `- ${p.name} (\`import ${PREINSTALLED_IMPORT_NAMES[p.name] ?? p.name}\`) — ${p.reason}`
).join("\n");

const TOOL_DESCRIPTION = `Run Python 3 in an isolated sandbox to compute results, transform data, or produce downloadable files. Always pick a path the sandbox already supports and run the script ONCE; if it fails, report the failure rather than retrying with a variant.

Library policy:
- Simple Word/PDF/text/JSON/HTML outputs — prefer the zero-dependency helpers documented below; call them directly as globals.
- Pre-installed packages — use these directly with the import names below. No need to list them in \`requirements\`:
${PREINSTALLED_CATALOG_LINES}
- On-demand packages — pass \`requirements: ["scipy", ...]\` from the curated install allowlist. Unknown / typo-squat names abort the run before install.
- Anything outside both lists — code around it using stdlib + the pre-installed set. Do not invent helpers, and do not request packages that aren't on the allowlist.

Sandbox rules:
- Network, subprocess, env access, and stdin are blocked at runtime; install access is only available before user code starts.
- Write generated files to the current working directory with simple filenames (e.g. "report.docx", "chart.png"). Files saved anywhere else are still captured into outputs/ via a redirector, but stick to relative names.
- Always end the script with a short \`print(...)\` summarising what was created.
- For zero-dependency outputs the runtime exposes helpers (signatures are exact):
  - \`create_word_docx(filename: str, text: str, *, title: str = "Document", centered: bool = True) -> str\`
  - \`create_text_pdf(filename: str, title: str, body: str) -> str\`
  - \`create_html_file(filename: str, title: str, body_html: str) -> str\`
  - \`write_text_file(filename: str, content: str) -> str\`
  - \`write_json_file(filename: str, data) -> str\`
  - \`write_binary_file(filename: str, data: bytes) -> str\`

When to use: any time the user asks for a downloadable / generated file (Word doc, Excel, PowerPoint, PDF, CSV, chart, image), data analysis on uploaded or sample data, calculations, or transformations that benefit from running real Python.`;

export const codeExecutionSkill: Skill<
  z.ZodObject<{
    code: z.ZodString;
    requirements: z.ZodOptional<z.ZodArray<z.ZodString>>;
    outputFormat: z.ZodOptional<z.ZodEnum<typeof outputFormats>>;
    summary: z.ZodOptional<z.ZodString>;
  }>
> = {
  id: "code-execution",
  name: "Code execution",
  description: TOOL_DESCRIPTION,
  whenToUse:
    "Generate downloadable files (Word, Excel, PowerPoint, PDF, charts), run data analysis, or perform calculations that need real Python.",
  category: "automation",
  tier: "hand-authored",
  inputSchema: z.object({
    code: z
      .string()
      .min(1)
      .max(CODE_EXECUTION_LIMITS.codeMaxChars)
      .describe(
        "Self-contained Python 3 source. Write outputs as files in the current working directory using simple filenames. Network and subprocess access are blocked. Pre-installed: pandas, numpy, matplotlib (Agg), python-docx, openpyxl, reportlab, Pillow, python-pptx, pypdf, markdown, beautifulsoup4, lxml. Request more via 'requirements'."
      ),
    requirements: z
      .array(z.string().min(1).max(64))
      .max(CODE_EXECUTION_LIMITS.maxOnDemandPackages)
      .optional()
      .describe(
        "Optional pip packages to install before running. Must come from the curated install allowlist; unknown packages cause the run to fail fast."
      ),
    outputFormat: z
      .enum(outputFormats)
      .optional()
      .describe(
        "Hint for the expected output type. Used to validate that the run actually produced a file when one is expected."
      ),
    summary: z
      .string()
      .max(200)
      .optional()
      .describe(
        "One-line description of what this run is doing, shown to the user as the step subtitle."
      ),
  }),
  execute: async ({ code, requirements, outputFormat, summary }, ctx) => {
    const userId = ctx.session.user.id;

    const validatedRequirements: string[] = [];
    const rejectedRequirements: { name: string; reason: string }[] = [];
    for (const raw of requirements ?? []) {
      const result = validatePackageName(raw);
      if (result.ok) {
        validatedRequirements.push(result.canonical);
      } else {
        rejectedRequirements.push({ name: raw, reason: result.reason });
      }
    }

    if (rejectedRequirements.length > 0) {
      throw new Error(
        `Refused to install unsafe / unknown packages: ${rejectedRequirements
          .map((r) => `${r.name} (${r.reason})`)
          .join(
            "; "
          )}. Choose from the install allowlist or use the pre-installed set.`
      );
    }

    await checkDailyQuota(userId);
    const release = await acquireSlot(userId);

    const plan = [
      { id: "execute", title: "Run Python" },
      { id: "store", title: "Store generated files" },
    ];
    ctx.emit({ kind: "plan", steps: plan });

    try {
      const execution = await ctx.step(
        {
          id: "execute",
          title: "Run Python",
          detail:
            summary ??
            (outputFormat ? `Producing ${outputFormat}` : "Executing"),
        },
        async () =>
          getCodeRunner()({
            code,
            runId: ctx.runId,
            requirements: validatedRequirements,
          })
      );

      if (execution.timedOut) {
        throw new Error(
          `Python execution timed out after ${CODE_EXECUTION_LIMITS.timeoutMs / 1000}s.`
        );
      }
      if (execution.exitCode !== 0) {
        const detail = trimForResult(
          execution.stderr || execution.stdout,
          1500
        );
        const installNote =
          execution.installFailures.length > 0
            ? ` Install failures during this run: ${execution.installFailures
                .map((f) => `${f.name} (${f.reason})`)
                .join("; ")}.`
            : "";
        throw new Error(
          `Python execution failed (exit ${execution.exitCode}). ${detail}${installNote}`
        );
      }
      if (
        outputFormat &&
        outputFormat !== "none" &&
        execution.files.length === 0
      ) {
        throw new Error(
          `Run completed but produced no ${outputFormat} file. Make sure the script writes the file to the current directory using a simple filename.`
        );
      }

      const stored = await ctx.step(
        {
          id: "store",
          title: "Store generated files",
          detail:
            execution.files.length > 0
              ? `${execution.files.length} file(s) within size limits`
              : "No files",
        },
        async () => {
          try {
            return await storeGeneratedFiles({
              files: execution.files,
              userId,
              runId: ctx.runId,
            });
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            throw new Error(
              `Generated files were produced but could not be stored: ${reason}. Check that the GeneratedFile table exists in the database (run 'pnpm db:migrate') and that BLOB_READ_WRITE_TOKEN is set if blob storage is enabled.`
            );
          }
        }
      );

      const missingUrls = stored.some((file) => !file.downloadUrl);
      if (missingUrls) {
        ctx.emit({
          kind: "log",
          level: "warn",
          message:
            "Generated files were not uploaded because blob storage is not configured.",
        });
      }

      if (execution.installFailures.length > 0) {
        ctx.emit({
          kind: "log",
          level: "warn",
          message: `Some optional packages failed to install: ${execution.installFailures
            .map((f) => f.name)
            .join(", ")}`,
        });
      }

      return {
        summary: trimForResult(execution.stdout.trim(), 2000),
        stderr: trimForResult(execution.stderr.trim(), 800),
        files: stored,
        installed: execution.installed,
        installFailures: execution.installFailures,
        limits: {
          timeoutMs: CODE_EXECUTION_LIMITS.timeoutMs,
          maxOutputFiles: CODE_EXECUTION_LIMITS.maxOutputFiles,
          maxOutputFileBytes: CODE_EXECUTION_LIMITS.maxOutputFileBytes,
          maxTotalOutputBytes: CODE_EXECUTION_LIMITS.maxTotalOutputBytes,
          retentionDays: CODE_EXECUTION_LIMITS.retentionDays,
          retentionMaxFilesPerUser:
            CODE_EXECUTION_LIMITS.retentionMaxFilesPerUser,
        },
      };
    } finally {
      await release();
    }
  },
};

function trimForResult(value: string, maxChars: number) {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, maxChars)}\n...[truncated]`;
}
