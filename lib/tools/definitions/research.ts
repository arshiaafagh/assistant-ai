import { z } from "zod";
import type { Tool, ToolRoutedTextResult } from "../types";

const MAX_QUESTIONS = 5;

export const researchTool: Tool<z.ZodObject<{ topic: z.ZodString }>> = {
  id: "research",
  name: "Research",
  description:
    "Multi-step research: plans sub-questions, investigates each, synthesizes a report.",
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
  execute: async ({ topic }, ctx) => {
    ctx.emit({
      kind: "plan",
      steps: [
        { id: "plan", title: "Plan research" },
        { id: "synthesize", title: "Write report" },
      ],
    });

    const planResult = await ctx.step(
      { id: "plan", title: "Planning sub-questions", detail: topic },
      () =>
        ctx.generateTextWithModelRouter({
          task: {
            taskType: "research-planning",
            goal: topic,
            preferredQualities: [
              "routing",
              "classification",
              "general reasoning",
              "synthesis",
            ],
            constraints: [
              `return ${MAX_QUESTIONS} or fewer concrete sub-questions`,
              "no preamble",
            ],
          },
          prompt: `Goal: ${topic}

Return 3-${MAX_QUESTIONS} specific sub-questions or tasks, one per line. Make them concrete, non-overlapping, and ordered. Output only the list.`,
          temperature: 0,
        })
    );

    const questions = parseQuestions(planResult.text);
    ctx.emit({
      kind: "plan",
      steps: [
        ...questions.map((question, index) => ({
          id: `q-${index}`,
          title: question,
        })),
        { id: "synthesize", title: "Write report" },
      ],
    });

    const answerResults = await Promise.all(
      questions.map((question, index) =>
        ctx.step({ id: `q-${index}`, title: question }, () =>
          ctx.generateTextWithModelRouter({
            task: {
              taskType: "research-answer",
              goal: question,
              preferredQualities: [
                "general reasoning",
                "synthesis",
                "business analysis",
              ],
              constraints: [
                "answer concisely",
                `context goal: ${topic}`,
                "say when uncertain",
              ],
            },
            prompt: `Sub-question: ${question}

Context goal: ${topic}

Answer in 2-4 concise sentences. If uncertain, say so explicitly.`,
            temperature: 0,
          })
        )
      )
    );

    const answers = answerResults.map((result) => result.text.trim());
    const synthesis = await ctx.step(
      { id: "synthesize", title: "Writing report" },
      () =>
        ctx.generateTextWithModelRouter({
          task: {
            taskType: "research-synthesis",
            goal: topic,
            preferredQualities: [
              "general reasoning",
              "synthesis",
              "business analysis",
              "agentic workflows",
            ],
            constraints: [
              "write one coherent report",
              "no meta-commentary",
              "lead with the answer",
            ],
          },
          prompt: `Goal: ${topic}

Partial answers:

${questions.map((q, i) => `Q: ${q}\nA: ${answers[i]}`).join("\n\n")}

Write a single coherent report that addresses the goal directly. Use short paragraphs and a tight structure. No throat-clearing, no apologies, no meta-commentary. Lead with the answer.`,
          temperature: 0,
        })
    );

    return {
      topic,
      report: synthesis.text.trim(),
      questions,
      answers,
      models: {
        planner: planResult.model.id,
        researchers: uniqueModelIds(answerResults),
        synthesizer: synthesis.model.id,
      },
    };
  },
};

function parseQuestions(text: string) {
  const questions = text
    .split("\n")
    .map((line) => line.replace(/^\s*[-*]?\s*\d*[.)]?\s*/, "").trim())
    .filter(Boolean)
    .slice(0, MAX_QUESTIONS);

  if (questions.length > 0) {
    return questions;
  }

  return [text.trim()].filter(Boolean);
}

function uniqueModelIds(results: ToolRoutedTextResult[]) {
  return Array.from(new Set(results.map((result) => result.model.id)));
}
