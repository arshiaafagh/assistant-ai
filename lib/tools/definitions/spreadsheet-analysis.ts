import "server-only";

import path from "node:path";
import { z } from "zod";
import { resolveToolSkills } from "@/lib/tools/skills";
import { storeGeneratedFiles } from "../code-execution/blob-storage";
import {
  CODE_EXECUTION_LIMITS,
  validatePackageName,
} from "../code-execution/config";
import { reviewGeneratedFileExposure } from "../code-execution/file-exposure";
import {
  getCodeRunner,
  type PythonInputFile,
} from "../code-execution/python-runner";
import { acquireSlot, checkDailyQuota } from "../code-execution/quota";
import { extractCanvasSpecFromStdout } from "../spreadsheet-analysis/canvas-extractor";
import { planSpreadsheetAnalysisScript } from "../spreadsheet-analysis/planner";
import type { Tool, ToolInputFile } from "../types";

const spreadsheetMediaTypes = new Set([
  "text/csv",
  "application/csv",
  "application/json",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

const spreadsheetExtensions = new Set([".csv", ".json", ".xls", ".xlsx"]);

const outputPreferences: [
  "summary",
  "cleaned-csv",
  "cleaned-xlsx",
  "chart",
  "json",
] = ["summary", "cleaned-csv", "cleaned-xlsx", "chart", "json"];

const toolFileSchema = z.object({
  url: z.string().url(),
  name: z.string().min(1).max(200),
  mediaType: z.string().min(1).max(120),
});

export const spreadsheetAnalysisTool: Tool<
  z.ZodObject<{
    goal: z.ZodString;
    outputPreference: z.ZodOptional<z.ZodEnum<typeof outputPreferences>>;
    files: z.ZodOptional<z.ZodArray<typeof toolFileSchema>>;
  }>
> = {
  id: "spreadsheet-analysis",
  name: "Spreadsheet analysis",
  description:
    "Analyze uploaded CSV, JSON, XLS, or XLSX files with a model-routed Python workflow. Charts and dashboards render as a native inline canvas (not a static PNG); cleaned exports return as downloadable files.",
  whenToUse:
    "Use when the user uploads spreadsheet or tabular data and asks for analysis, summaries, charts, dashboards, distribution/breakdown, comparisons, KPI overviews, cleaning, or exported results. For chart/dashboard requests on uploaded data, prefer this tool over render-canvas — it reads the file and emits a native canvas inline.",
  category: "data",
  tier: "hand-authored",
  inputSchema: z.object({
    goal: z
      .string()
      .min(1)
      .max(2000)
      .describe("The user's spreadsheet/data analysis goal."),
    outputPreference: z
      .enum(outputPreferences)
      .optional()
      .describe(
        "Preferred result type. Defaults to summary unless the user asked for a cleaned file, chart, or JSON."
      ),
    files: z
      .array(toolFileSchema)
      .max(3)
      .optional()
      .describe(
        "Uploaded spreadsheet files from the conversation. The tool will use recent uploaded files automatically if omitted."
      ),
  }),
  execute: async ({ files = [], goal, outputPreference = "summary" }, ctx) => {
    const userId = ctx.session.user.id;
    const candidateFiles = selectSpreadsheetFiles(ctx.recentFiles, files);

    console.log("[SPREADSHEET_ANALYSIS] start", {
      runId: ctx.runId,
      userId,
      goal,
      outputPreference,
      candidateFiles: candidateFiles.map((file) => ({
        name: file.name,
        mediaType: file.mediaType,
        url: file.url,
      })),
    });

    if (candidateFiles.length === 0) {
      throw new Error(
        "No uploaded CSV, JSON, XLS, or XLSX file was found for spreadsheet analysis."
      );
    }

    await checkDailyQuota(userId);
    const release = await acquireSlot(userId);

    ctx.emit({
      kind: "plan",
      steps: [
        { id: "fetch", title: "Fetch uploaded spreadsheet" },
        { id: "route", title: "Select analysis model" },
        { id: "skills", title: "Select tool skills" },
        { id: "plan", title: "Plan Python analysis" },
        { id: "execute", title: "Run spreadsheet analysis" },
        { id: "render", title: "Render result" },
      ],
    });

    try {
      const inputFiles = await ctx.step(
        {
          id: "fetch",
          title: "Fetch uploaded spreadsheet",
          detail: `${candidateFiles.length} file(s)`,
        },
        () => fetchInputFiles(candidateFiles, ctx.signal)
      );

      const selectedModel = await ctx.step(
        {
          id: "route",
          title: "Select analysis model",
          detail: "Choosing from model catalog",
        },
        () =>
          ctx.selectModelForTask({
            taskType: "spreadsheet-script-planning",
            goal,
            preferredQualities: [
              "spreadsheet reasoning",
              "data analysis planning",
              "Python generation",
              "structured outputs",
            ],
            constraints: [
              "must generate one sandbox-safe Python script",
              "must use uploaded CSV/JSON/XLS/XLSX files",
              `output preference: ${outputPreference}`,
            ],
          })
      );

      const selectedSkills = await ctx.step(
        {
          id: "skills",
          title: "Select tool skills",
          detail: "Checking repo-local tool skills",
        },
        () =>
          resolveToolSkills({
            context: ctx,
            goal,
            outputHint: outputPreference,
            toolId: "spreadsheet-analysis",
          })
      );

      const scriptPlan = await ctx.step(
        {
          id: "plan",
          title: "Plan Python analysis",
          detail:
            selectedSkills.length > 0
              ? `${selectedModel.label}; ${selectedSkills.length} skill(s)`
              : selectedModel.label,
        },
        () =>
          planSpreadsheetAnalysisScript({
            files: inputFiles.map((file) => ({
              filename: file.filename,
              mediaType: file.mediaType,
              size: file.data.byteLength,
            })),
            goal,
            model: selectedModel,
            outputPreference,
            skills: selectedSkills,
          })
      );

      const requirements = validateRequirements(scriptPlan.requirements);

      console.log("[SPREADSHEET_ANALYSIS] executing generated script", {
        runId: ctx.runId,
        codeChars: scriptPlan.code.length,
        requirements,
        expectedOutputFormat: scriptPlan.expectedOutputFormat,
        requiresFile: scriptPlan.requiresFile,
        inputFiles: inputFiles.map((file) => file.filename),
      });

      const execution = await ctx.step(
        {
          id: "execute",
          title: "Run spreadsheet analysis",
          detail: scriptPlan.summary,
        },
        () =>
          getCodeRunner()({
            code: scriptPlan.code,
            inputFiles,
            requirements,
            runId: ctx.runId,
          })
      );

      if (execution.timedOut) {
        throw new Error(
          `Spreadsheet analysis timed out after ${CODE_EXECUTION_LIMITS.timeoutMs / 1000}s.`
        );
      }
      if (execution.exitCode !== 0) {
        throw new Error(
          `Spreadsheet analysis failed (exit ${execution.exitCode}). ${trimForResult(
            execution.stderr || execution.stdout,
            1500
          )}`
        );
      }

      if (scriptPlan.outputMode === "canvas") {
        const { spec, cleanedStdout } = await ctx.step(
          {
            id: "render",
            title: "Render result",
            detail: "Parsing canvas spec",
          },
          async () => extractCanvasSpecFromStdout(execution.stdout)
        );

        console.log("[SPREADSHEET_ANALYSIS] completed (canvas)", {
          runId: ctx.runId,
          stdoutChars: execution.stdout.length,
          stderrChars: execution.stderr.length,
          blocks: spec.blocks.length,
        });

        return {
          spec,
          summary: trimForResult(cleanedStdout, 2400),
          stderr: trimForResult(execution.stderr.trim(), 800),
          files: [],
          model: selectedModel.id,
          modelProvider: selectedModel.provider,
          generatedCodeChars: scriptPlan.code.length,
          installed: execution.installed,
          installFailures: execution.installFailures,
          outputMode: scriptPlan.outputMode,
          skills: selectedSkills.map((skill) => ({
            name: skill.name,
            reason: skill.reason,
          })),
        };
      }

      if (scriptPlan.requiresFile && execution.files.length === 0) {
        throw new Error(
          `Spreadsheet analysis completed but produced no file even though the planner decided a durable file was needed: ${scriptPlan.fileDecisionReason}`
        );
      }

      const exposure = await ctx.step(
        {
          id: "render",
          title: "Render result",
          detail:
            execution.files.length > 0
              ? `${execution.files.length} generated file(s)`
              : "No generated files",
        },
        () =>
          reviewGeneratedFileExposure({
            context: ctx,
            executionStderr: execution.stderr,
            executionStdout: execution.stdout,
            explicitFileRequest: isExplicitSpreadsheetFileRequest({
              goal,
              outputPreference,
            }),
            files: execution.files,
            outputHint: scriptPlan.expectedOutputFormat,
            plannerFileDecision: {
              requiresFile: scriptPlan.requiresFile,
              reason: scriptPlan.fileDecisionReason,
            },
            toolId: "spreadsheet-analysis",
            userGoal: goal,
          })
      );

      const stored = await storeGeneratedFiles({
        files: exposure.exposedFiles,
        userId,
        runId: ctx.runId,
      });

      console.log("[SPREADSHEET_ANALYSIS] completed", {
        runId: ctx.runId,
        stdoutChars: execution.stdout.length,
        stderrChars: execution.stderr.length,
        outputFiles: stored.map((file) => ({
          filename: file.filename,
          mediaType: file.mediaType,
          size: file.size,
          hasDownloadUrl: Boolean(file.downloadUrl),
        })),
      });

      return {
        summary: trimForResult(execution.stdout.trim(), 2400),
        stderr: trimForResult(execution.stderr.trim(), 800),
        files: stored,
        model: selectedModel.id,
        modelProvider: selectedModel.provider,
        generatedCodeChars: scriptPlan.code.length,
        installed: execution.installed,
        installFailures: execution.installFailures,
        hiddenFiles: exposure.hiddenFiles,
        fileDecision: exposure.fileDecision,
        outputMode: scriptPlan.outputMode,
        skills: selectedSkills.map((skill) => ({
          name: skill.name,
          reason: skill.reason,
        })),
      };
    } finally {
      await release();
    }
  },
};

function selectSpreadsheetFiles(
  recentFiles: ToolInputFile[],
  requestedFiles: ToolInputFile[]
) {
  const recentByUrl = new Map(recentFiles.map((file) => [file.url, file]));
  const requestedFromRecent = requestedFiles
    .map((file) => recentByUrl.get(file.url))
    .filter((file): file is ToolInputFile => Boolean(file));
  const source =
    requestedFromRecent.length > 0 ? requestedFromRecent : recentFiles;

  return source.filter((file) => {
    const extension = path.extname(file.name).toLowerCase();
    return (
      spreadsheetMediaTypes.has(file.mediaType) ||
      spreadsheetExtensions.has(extension)
    );
  });
}

function isExplicitSpreadsheetFileRequest({
  goal,
  outputPreference,
}: {
  goal: string;
  outputPreference: string;
}) {
  if (outputPreference !== "summary") {
    return true;
  }

  return /\b(download|export|file|workbook|spreadsheet|xlsx|csv|json|chart|png|cleaned)\b/i.test(
    goal
  );
}

async function fetchInputFiles(
  files: ToolInputFile[],
  signal?: AbortSignal
): Promise<(PythonInputFile & { mediaType: string })[]> {
  const results: (PythonInputFile & { mediaType: string })[] = [];

  for (const [index, file] of files.entries()) {
    console.log("[SPREADSHEET_ANALYSIS] fetching input file", {
      index,
      name: file.name,
      mediaType: file.mediaType,
      url: file.url,
    });

    assertAllowedUploadedFileUrl(file.url);
    const response = await fetch(file.url, signal ? { signal } : undefined);
    if (!response.ok) {
      throw new Error(
        `Could not fetch uploaded file "${file.name}" (${response.status}).`
      );
    }

    const data = Buffer.from(await response.arrayBuffer());
    if (data.byteLength > CODE_EXECUTION_LIMITS.maxOutputFileBytes) {
      throw new Error(
        `Uploaded file "${file.name}" exceeds the ${CODE_EXECUTION_LIMITS.maxOutputFileBytes} byte analysis limit.`
      );
    }

    results.push({
      filename: safeFilename(file.name, index),
      mediaType: file.mediaType,
      data,
    });
  }

  return results;
}

function assertAllowedUploadedFileUrl(rawUrl: string) {
  const url = new URL(rawUrl);
  const isVercelBlob =
    url.protocol === "https:" &&
    (url.hostname === "blob.vercel-storage.com" ||
      url.hostname.endsWith(".blob.vercel-storage.com"));
  const isLocalDev =
    process.env.NODE_ENV !== "production" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1");

  if (!(isVercelBlob || isLocalDev)) {
    throw new Error(
      "Uploaded spreadsheet URL is not from a trusted file host."
    );
  }
}

function validateRequirements(requirements: string[]) {
  const validated: string[] = [];
  const rejected: { name: string; reason: string }[] = [];

  for (const requirement of requirements) {
    const result = validatePackageName(requirement);
    if (result.ok) {
      validated.push(result.canonical);
    } else {
      rejected.push({ name: requirement, reason: result.reason });
    }
  }

  if (rejected.length > 0) {
    throw new Error(
      `Selected analysis model requested unsupported Python packages: ${rejected
        .map((entry) => `${entry.name} (${entry.reason})`)
        .join("; ")}.`
    );
  }

  return validated;
}

function safeFilename(filename: string, index: number) {
  const safe = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
  return safe || `spreadsheet-${index + 1}.csv`;
}

function trimForResult(value: string, maxChars: number) {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, maxChars)}\n...[truncated]`;
}
