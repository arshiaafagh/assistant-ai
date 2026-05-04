/**
 * Browser discovery Mastra workflow.
 *
 * Defines the DAG structure for a Tier 3 discovery run.
 * The actual execution is delegated to lib/browser-control/discovery/index.ts
 * which owns the Browserbase session lifecycle and progress emission.
 *
 * This workflow is registered so that:
 * - Mastra's tracing and telemetry hooks can observe browser runs.
 * - Future parallel sub-task orchestration (Phase 5+) can fork from here.
 */

import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";

const inputSchema = z.object({
  goal: z.string().min(1),
  userId: z.string().min(1),
});

const outputSchema = z.object({
  ok: z.boolean(),
  summary: z.string(),
  workflowId: z.string().optional(),
  sessionId: z.string(),
  durationMs: z.number(),
});

const discoverStep = createStep({
  id: "discover",
  description:
    "Run Tier 3 AI discovery via Stagehand on a live Browserbase session",
  inputSchema,
  outputSchema,
  execute: ({ inputData }) => {
    // Actual discovery is invoked from the tool's execute via runWebAutomation.
    // This step definition exists for DAG registration and future tracing.
    return Promise.resolve({
      ok: false,
      summary: `Discovery step not invoked directly — use runWebAutomation (goal: ${inputData.goal})`,
      sessionId: "",
      durationMs: 0,
    });
  },
});

export const browserDiscoveryWorkflow = createWorkflow({
  id: "browser-discovery",
  description:
    "Tier 3: AI-driven browser discovery — runs Stagehand on a live browser to complete a user goal, then saves the workflow for future Tier 2 reuse.",
  inputSchema,
  outputSchema,
})
  .then(discoverStep)
  .commit();
