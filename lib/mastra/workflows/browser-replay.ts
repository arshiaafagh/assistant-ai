/**
 * Browser replay Mastra workflow.
 *
 * Defines the DAG structure for a Tier 2 cached workflow replay.
 * The actual execution is delegated to lib/browser-control/replay/engine.ts
 * which drives raw Playwright with no AI calls during execution.
 *
 * Registered so Mastra tracing can observe Tier 2 runs separately from Tier 3,
 * and so Phase 4 self-healing can be wired as a branch from the replay step.
 */

import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";

const inputSchema = z.object({
  workflowId: z.string().min(1),
  goal: z.string().min(1),
  userId: z.string().min(1),
});

const outputSchema = z.object({
  ok: z.boolean(),
  summary: z.string(),
  workflowId: z.string(),
  durationMs: z.number(),
  failedStepIndex: z.number().optional(),
});

const replayStep = createStep({
  id: "replay",
  description:
    "Execute a saved BrowserWorkflow via raw Playwright — no AI calls",
  inputSchema,
  outputSchema,
  execute: ({ inputData }) => {
    // Actual replay is invoked from the tool's execute via runWebAutomation.
    // This step definition exists for DAG registration and future tracing.
    return Promise.resolve({
      ok: false,
      summary: `Replay step not invoked directly — use runWebAutomation (workflowId: ${inputData.workflowId})`,
      workflowId: inputData.workflowId,
      durationMs: 0,
    });
  },
});

export const browserReplayWorkflow = createWorkflow({
  id: "browser-replay",
  description:
    "Tier 2: cached workflow replay — executes saved steps via raw Playwright, no AI model calls during execution.",
  inputSchema,
  outputSchema,
})
  .then(replayStep)
  .commit();
