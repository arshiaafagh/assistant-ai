import "server-only";

import { z } from "zod";
import { resolveToolSkills } from "@/lib/tools/skills";
import { storeGeneratedFiles } from "../code-execution/blob-storage";
import {
  CODE_EXECUTION_LIMITS,
  validatePackageName,
} from "../code-execution/config";
import { reviewGeneratedFileExposure } from "../code-execution/file-exposure";
import {
  codeExecutionOutputFormats,
  outputFormatRequiresFile,
  planCodeExecutionScript,
} from "../code-execution/planner";
import { getScriptRunner } from "../code-execution/script-runner";
import { acquireSlot, checkDailyQuota } from "../code-execution/quota";
import type { Tool } from "../types";

const TOOL_DESCRIPTION =
  "Execute a Linux script (bash, Python, or Node.js) inside an isolated sandbox to automate any task: document generation, media conversion, data analysis, image processing, archive packaging, JSON transformation, and more.";

export const codeExecutionTool: Tool<
  z.ZodObject<{
    task: z.ZodString;
    outputFormat: z.ZodOptional<z.ZodEnum<typeof codeExecutionOutputFormats>>;
    summary: z.ZodOptional<z.ZodString>;
  }>
> = {
  id: "code-execution",
  name: "Linux execution",
  description: TOOL_DESCRIPTION,
  whenToUse:
    "Use for any task that benefits from running real code: generate downloadable files (Word, Excel, PowerPoint, PDF, CSV, HTML), convert between formats (Markdown→PDF via pandoc, video/audio via ffmpeg, images via ImageMagick), run data analysis or calculations, process JSON with jq, create archives, or perform any multi-step shell pipeline. Prefer this tool over prose whenever the user needs a concrete, downloadable artifact or a computation the model cannot do inline.",
  category: "automation",
  tier: "hand-authored",
  inputSchema: z.object({
    task: z
      .string()
      .min(1)
      .max(CODE_EXECUTION_LIMITS.promptMaxChars)
      .describe(
        "Natural-language description of the task. The tool will choose the best language (bash, Python, or Node.js) and generate the script internally."
      ),
    outputFormat: z
      .enum(codeExecutionOutputFormats)
      .optional()
      .describe(
        "Hint for the expected output type. Use text for stdout-only answers, none when no output file is expected."
      ),
    summary: z
      .string()
      .max(200)
      .optional()
      .describe(
        "One-line description of what this run is doing, shown to the user as the step subtitle."
      ),
  }),
  execute: async ({ outputFormat, summary, task }, ctx) => {
    const userId = ctx.session.user.id;

    await checkDailyQuota(userId);
    const release = await acquireSlot(userId);

    const plan = [
      { id: "route", title: "Select model" },
      { id: "skills", title: "Select tool skills" },
      { id: "plan", title: "Plan script" },
      { id: "execute", title: "Run script" },
      { id: "review", title: "Review generated files" },
      { id: "store", title: "Store generated files" },
    ];
    ctx.emit({ kind: "plan", steps: plan });

    try {
      const selectedModel = await ctx.step(
        {
          id: "route",
          title: "Select model",
          detail: "Choosing from model catalog",
        },
        () =>
          ctx.selectModelForTask({
            taskType: "python-script-planning",
            goal: task,
            preferredQualities: [
              "code generation",
              "bash scripting",
              "Python generation",
              "debugging",
              "structured outputs",
            ],
            constraints: [
              "must generate one complete runnable script (bash, python, or node)",
              `requested output format: ${outputFormat ?? "infer"}`,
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
            goal: task,
            outputHint: outputFormat,
            toolId: "code-execution",
          })
      );

      const scriptPlan = await ctx.step(
        {
          id: "plan",
          title: "Plan script",
          detail:
            selectedSkills.length > 0
              ? `${selectedModel.label}; ${selectedSkills.length} skill(s)`
              : selectedModel.label,
        },
        () =>
          planCodeExecutionScript({
            model: selectedModel,
            outputFormat,
            skills: selectedSkills,
            task,
          })
      );

      const validatedRequirements =
        scriptPlan.language === "python"
          ? validateRequirements(scriptPlan.requirements)
          : assertNoRequirements(scriptPlan.requirements, scriptPlan.language);

      const expectedOutputFormat =
        outputFormat ?? scriptPlan.expectedOutputFormat;

      const langLabel =
        scriptPlan.language === "bash"
          ? "Bash"
          : scriptPlan.language === "node"
            ? "Node.js"
            : "Python";

      const execution = await ctx.step(
        {
          id: "execute",
          title: `Run ${langLabel}`,
          detail:
            summary ??
            scriptPlan.summary ??
            (expectedOutputFormat
              ? `Producing ${expectedOutputFormat}`
              : "Executing"),
        },
        async () =>
          getScriptRunner()({
            language: scriptPlan.language,
            code: scriptPlan.code,
            runId: ctx.runId,
            requirements: validatedRequirements,
          })
      );

      console.log("[CODE_EXECUTION] script finished", {
        runId: ctx.runId,
        language: scriptPlan.language,
        exitCode: execution.exitCode,
        timedOut: execution.timedOut,
        stdoutChars: execution.stdout.length,
        stderrChars: execution.stderr.length,
        fileCount: execution.files.length,
        files: execution.files.map((f) => ({
          filename: f.filename,
          size: f.size,
        })),
        plannerRequiresFile: scriptPlan.requiresFile,
        plannerFileReason: scriptPlan.fileDecisionReason,
      });

      if (execution.timedOut) {
        throw new Error(
          `Execution timed out after ${CODE_EXECUTION_LIMITS.timeoutMs / 1000}s.`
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
          `${langLabel} execution failed (exit ${execution.exitCode}). ${detail}${installNote}`
        );
      }
      if (scriptPlan.requiresFile && execution.files.length === 0) {
        const stdoutTail = trimForResult(execution.stdout.trim(), 600);
        const stderrTail = trimForResult(execution.stderr.trim(), 600);
        const codePreview = trimForResult(scriptPlan.code, 1200);
        console.warn("[CODE_EXECUTION] no file produced", {
          runId: ctx.runId,
          language: scriptPlan.language,
          plannerReason: scriptPlan.fileDecisionReason,
          stdout: stdoutTail,
          stderr: stderrTail,
          codePreview,
        });
        throw new Error(
          `${langLabel} run completed (exit 0) but produced no collectable file in outputs/. Planner reason: ${scriptPlan.fileDecisionReason}.\n\nstdout: ${stdoutTail || "(empty)"}\n\nstderr: ${stderrTail || "(empty)"}\n\nThis usually means the script wrote the file to the working directory or /tmp instead of ./outputs/. Re-run with an explicit instruction to write to outputs/.`
        );
      }

      const exposure = await ctx.step(
        {
          id: "review",
          title: "Review generated files",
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
            explicitFileRequest: outputFormatRequiresFile(outputFormat),
            files: execution.files,
            outputHint: expectedOutputFormat,
            plannerFileDecision: {
              requiresFile: scriptPlan.requiresFile,
              reason: scriptPlan.fileDecisionReason,
            },
            toolId: "code-execution",
            userGoal: task,
          })
      );

      const stored = await ctx.step(
        {
          id: "store",
          title: "Store generated files",
          detail:
            exposure.exposedFiles.length > 0
              ? `${exposure.exposedFiles.length} exposed file(s)`
              : "No files",
        },
        async () => {
          try {
            return await storeGeneratedFiles({
              files: exposure.exposedFiles,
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

      if (
        scriptPlan.systemPackages.length > 0 &&
        execution.exitCode !== null &&
        execution.exitCode !== 0
      ) {
        ctx.emit({
          kind: "log",
          level: "warn",
          message: `Script declared system packages [${scriptPlan.systemPackages.join(", ")}] that may not be pre-installed in the sandbox image.`,
        });
      }

      return {
        language: scriptPlan.language,
        summary: trimForResult(execution.stdout.trim(), 2000),
        stderr: trimForResult(execution.stderr.trim(), 800),
        files: stored,
        hiddenFiles: exposure.hiddenFiles,
        fileDecision: exposure.fileDecision,
        skills: selectedSkills.map((skill) => ({
          name: skill.name,
          reason: skill.reason,
        })),
        model: selectedModel.id,
        modelProvider: selectedModel.provider,
        generatedCodeChars: scriptPlan.code.length,
        systemPackages: scriptPlan.systemPackages,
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

function validateRequirements(requirements: string[]) {
  const validated: string[] = [];
  const rejected: { name: string; reason: string }[] = [];
  for (const raw of requirements) {
    const result = validatePackageName(raw);
    if (result.ok) {
      validated.push(result.canonical);
    } else {
      rejected.push({ name: raw, reason: result.reason });
    }
  }

  if (rejected.length > 0) {
    throw new Error(
      `Selected code model requested unsupported Python packages: ${rejected
        .map((r) => `${r.name} (${r.reason})`)
        .join(
          "; "
        )}. Choose from the install allowlist or use the pre-installed set.`
    );
  }

  return validated;
}

function assertNoRequirements(
  requirements: string[],
  language: string
): string[] {
  if (requirements.length > 0) {
    throw new Error(
      `Planner returned pip requirements [${requirements.join(", ")}] for a ${language} script. Python packages are only valid when language is "python".`
    );
  }
  return [];
}

function trimForResult(value: string, maxChars: number) {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, maxChars)}\n...[truncated]`;
}
