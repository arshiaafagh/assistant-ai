import { Mastra } from "@mastra/core";
import { plannerAgent, researcherAgent, synthesizerAgent } from "./agents";
import { browserExtractorAgent, browserValidatorAgent } from "./agents/browser";
import { researchWorkflow } from "./workflows/research";
import { browserDiscoveryWorkflow } from "./workflows/browser-discovery";
import { browserReplayWorkflow } from "./workflows/browser-replay";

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
    "browser-extractor": browserExtractorAgent,
    "browser-validator": browserValidatorAgent,
  },
  workflows: {
    research: researchWorkflow,
    "browser-discovery": browserDiscoveryWorkflow,
    "browser-replay": browserReplayWorkflow,
  },
});

export type AppMastra = typeof mastra;
