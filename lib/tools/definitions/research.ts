import { z } from "zod";
import { mastra } from "@/lib/mastra";
import type { Skill } from "../types";

// A multi-agent skill backed by a Mastra workflow.
//
// The workflow itself emits granular `step` and `plan` progress events
// via lib/skills/runtime — those flow back to the UI through the
// AsyncLocalStorage emitter the skill registry installs.

export const researchSkill: Skill<z.ZodObject<{ topic: z.ZodString }>> = {
  id: "research",
  name: "Research",
  description:
    "Multi-agent research: plans sub-questions, investigates each, synthesizes a report.",
  whenToUse:
    "Use when the user asks to research, investigate, compare, or produce a structured overview of a topic that benefits from multi-source reasoning.",
  category: "research",
  tier: "hand-authored",
  inputSchema: z.object({
    topic: z
      .string()
      .min(1)
      .describe("The research goal, written as a question or directive."),
  }),
  execute: async ({ topic }) => {
    const workflow = mastra.getWorkflow("research");
    const run = await workflow.createRun();
    const result = await run.start({ inputData: { topic } });

    if (result.status !== "success") {
      throw new Error(
        `Research workflow ${result.status}${
          "error" in result && result.error ? `: ${String(result.error)}` : ""
        }`
      );
    }

    return result.result;
  },
};
