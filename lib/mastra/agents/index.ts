import { Agent } from "@mastra/core/agent";
import { gateway } from "ai";

// All Mastra agents share the same Vercel AI Gateway provider that the
// chat already uses, so model routing/billing stays unified.

// Planner — decomposes a user goal into a numbered list of research questions.
export const plannerAgent = new Agent({
  id: "planner",
  name: "planner",
  description:
    "Decomposes a research goal into 3-5 specific sub-questions or tasks.",
  instructions:
    "You are a research planner. Given a topic or goal, return a tight, numbered list of 3-5 sub-questions or tasks that, answered together, would resolve the goal. Be concrete, non-overlapping, and ordered. Output only the list, one item per line, no preamble.",
  model: gateway.languageModel("mistral/mistral-small"),
});

// Researcher — answers a single sub-question concisely with sources where possible.
export const researcherAgent = new Agent({
  id: "researcher",
  name: "researcher",
  description:
    "Investigates one specific sub-question and returns a concise, factual answer.",
  instructions: `You are a focused researcher. Given a single sub-question, produce a concise answer (2-4 sentences) grounded in what you know. If you are uncertain, say so explicitly. Do not hedge unnecessarily. Do not pad. If you cite, use plain text references like "(source: name)".`,
  model: gateway.languageModel("mistral/mistral-small"),
});

// Synthesizer — combines partial answers into a single coherent report.
export const synthesizerAgent = new Agent({
  id: "synthesizer",
  name: "synthesizer",
  description:
    "Synthesizes partial answers into a single coherent, well-structured report.",
  instructions:
    "You are a synthesizer. You receive a goal plus several partial answers. Produce a single coherent response that addresses the goal directly. Use short paragraphs and a tight structure. No throat-clearing, no apologies, no meta-commentary. Lead with the answer.",
  model: gateway.languageModel("moonshotai/kimi-k2.5"),
});
