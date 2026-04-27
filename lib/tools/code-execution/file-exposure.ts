import "server-only";

import { z } from "zod";
import { extractJsonObject } from "@/lib/ai/model-router";
import type { ToolContext } from "../types";
import type { GeneratedFile } from "./python-runner";

export type HiddenGeneratedFile = {
  filename: string;
  mediaType: string;
  size: number;
  reason: string;
};

export type FileDecision = {
  requiresFile: boolean;
  reason: string;
};

export type FileExposureReview = {
  exposedFiles: GeneratedFile[];
  hiddenFiles: HiddenGeneratedFile[];
  fileDecision: FileDecision;
  reviewFailed?: boolean;
};

const exposureSchema = z.object({
  fileDecision: z.object({
    requiresFile: z.boolean(),
    reason: z.string().min(1).max(400),
  }),
  expose: z
    .array(
      z.object({
        filename: z.string().min(1).max(200),
        reason: z.string().min(1).max(300),
      })
    )
    .max(8)
    .default([]),
  hide: z
    .array(
      z.object({
        filename: z.string().min(1).max(200),
        reason: z.string().min(1).max(300),
      })
    )
    .max(8)
    .default([]),
});

export async function reviewGeneratedFileExposure({
  context,
  executionStderr,
  executionStdout,
  explicitFileRequest,
  files,
  outputHint,
  plannerFileDecision,
  toolId,
  userGoal,
}: {
  context: ToolContext;
  executionStderr: string;
  executionStdout: string;
  explicitFileRequest: boolean;
  files: GeneratedFile[];
  outputHint?: string;
  plannerFileDecision: FileDecision;
  toolId: string;
  userGoal: string;
}): Promise<FileExposureReview> {
  if (files.length === 0) {
    return {
      exposedFiles: [],
      hiddenFiles: [],
      fileDecision: plannerFileDecision,
    };
  }

  const fileBriefs = files.map((file) => ({
    filename: file.filename,
    mediaType: file.mediaType,
    size: file.size,
  }));

  try {
    const { text } = await context.generateTextWithModelRouter({
      task: {
        taskType: "generated-file-exposure-review",
        goal: userGoal,
        preferredQualities: [
          "classification",
          "artifact relevance",
          "user intent matching",
        ],
        constraints: [
          "choose only final user-facing deliverables",
          "hide intermediate/helper/source assets",
        ],
        toolId,
      },
      maxTokens: 1000,
      temperature: 0,
      prompt: `Decide which generated sandbox files should be exposed as downloads in the chat UI. Return only JSON.

Tool id:
${toolId}

User goal:
${userGoal}

Output hint:
${outputHint ?? "none"}

Planner file decision:
${JSON.stringify(plannerFileDecision)}

Execution stdout:
${truncate(executionStdout.trim(), 2400) || "(empty)"}

Execution stderr:
${truncate(executionStderr.trim(), 800) || "(empty)"}

Generated files:
${fileBriefs
  .map(
    (file) =>
      `- ${file.filename} (${file.mediaType}, ${Math.ceil(file.size / 1024)} KiB)`
  )
  .join("\n")}

Rules:
- Expose files only when they are final deliverables the user is likely to need.
- Hide intermediate data, helper files, logs, source assets, fonts, temporary charts, and duplicate exports.
- If stdout already answers the task and no durable artifact is needed, expose no files.
- If the user clearly asked for a downloadable artifact, expose the best matching final file.
- Re-evaluate whether a file is actually required after seeing stdout and generated files.

Return exactly:
{
  "fileDecision": { "requiresFile": false, "reason": "why a durable user-facing file is or is not needed" },
  "expose": [
    { "filename": "final-file.ext", "reason": "why this should be downloadable" }
  ],
  "hide": [
    { "filename": "helper-file.ext", "reason": "why this should not be shown" }
  ]
}`,
    });

    const review = exposureSchema.parse(JSON.parse(extractJsonObject(text)));
    return normalizeReview(files, review);
  } catch (error) {
    console.warn("[FILE_EXPOSURE] review failed; using fallback", {
      toolId,
      error: error instanceof Error ? error.message : String(error),
    });

    const exposedFiles = explicitFileRequest ? files : [];
    return {
      exposedFiles,
      hiddenFiles: files
        .filter((file) => !exposedFiles.includes(file))
        .map((file) => ({
          filename: file.filename,
          mediaType: file.mediaType,
          size: file.size,
          reason:
            "File exposure review failed, and this file was not required by an explicit downloadable-file request.",
        })),
      fileDecision: {
        requiresFile: explicitFileRequest,
        reason: explicitFileRequest
          ? "File exposure review failed, so generated files were exposed because the user explicitly requested a downloadable file."
          : "File exposure review failed, so generated files were hidden by default.",
      },
      reviewFailed: true,
    };
  }
}

function normalizeReview(
  files: GeneratedFile[],
  review: z.infer<typeof exposureSchema>
): FileExposureReview {
  const filesByName = new Map(files.map((file) => [file.filename, file]));
  const hideReasons = new Map(
    review.hide.map((file) => [file.filename, file.reason])
  );
  const exposedNames = new Set<string>();
  const exposedFiles: GeneratedFile[] = [];

  for (const file of review.expose) {
    const generatedFile = filesByName.get(file.filename);
    if (!generatedFile || exposedNames.has(file.filename)) {
      continue;
    }
    exposedNames.add(file.filename);
    exposedFiles.push(generatedFile);
  }

  const hiddenFiles = files
    .filter((file) => !exposedNames.has(file.filename))
    .map((file) => ({
      filename: file.filename,
      mediaType: file.mediaType,
      size: file.size,
      reason:
        hideReasons.get(file.filename) ??
        "Not selected as a final user-facing deliverable.",
    }));

  return {
    exposedFiles,
    hiddenFiles,
    fileDecision: review.fileDecision,
  };
}

function truncate(value: string, maxChars: number) {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, maxChars)}\n...[truncated]`;
}
