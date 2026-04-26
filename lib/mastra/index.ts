import { Mastra } from "@mastra/core";
import { plannerAgent, researcherAgent, synthesizerAgent } from "./agents";
import { researchWorkflow } from "./workflows/research";

// Single Mastra instance, shared by all tools that delegate to a workflow
// or call an agent directly. In-process; no separate server needed.
//
// To add a new agent or workflow:
//   1. Create it under lib/mastra/agents or lib/mastra/workflows.
//   2. Register it here.
//   3. Reference it from a tool in lib/tools/definitions/.

export const mastra = new Mastra({
  agents: {
    planner: plannerAgent,
    researcher: researcherAgent,
    synthesizer: synthesizerAgent,
  },
  workflows: {
    research: researchWorkflow,
  },
});

export type AppMastra = typeof mastra;
