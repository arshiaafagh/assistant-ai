import { Agent } from "@mastra/core/agent";
import { gateway } from "ai";

/**
 * Browser extractor — specialized for structured data extraction from a page
 * snapshot. Used by the orchestrator's browser_extract tool for complex
 * multi-element extractions where Stagehand's single-pass extract falls short.
 */
export const browserExtractorAgent = new Agent({
  id: "browser-extractor",
  name: "browser-extractor",
  description: "Extracts structured data from a page snapshot per a given schema.",
  instructions:
    "Extract structured data from the provided page snapshot. Return strict JSON matching the schema. No commentary, no preamble.",
  model: gateway.languageModel("anthropic/claude-haiku-4-5"),
  tools: {},
});

/**
 * Browser validator — post-Tier-3 outcome validation.
 * Given the user's goal and the final page state, decides whether the goal
 * was actually achieved. Returns { valid, confidence, reason }.
 */
export const browserValidatorAgent = new Agent({
  id: "browser-validator",
  name: "browser-validator",
  description: "Validates whether a browser task was completed successfully.",
  instructions:
    "Given a user goal and the final page state, decide whether the goal was achieved. Return strict JSON: { \"valid\": true|false, \"confidence\": 0.0..1.0, \"reason\": \"...\" }. No preamble.",
  model: gateway.languageModel("anthropic/claude-haiku-4-5"),
  tools: {},
});
