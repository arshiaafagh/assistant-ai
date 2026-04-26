import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { emitProgress, step } from "@/lib/tools/runtime";
import { plannerAgent, researcherAgent, synthesizerAgent } from "../agents";

// Multi-agent research workflow.
//
// Shape: planner -> parallel researchers -> synthesizer.
// Progress is streamed via `emitProgress` (AsyncLocalStorage), which the
// surrounding tool run wraps in a UI message stream writer.

const inputSchema = z.object({
  topic: z.string().min(1),
});

const planSchema = z.object({
  topic: z.string(),
  questions: z.array(z.string()),
});

const partialsSchema = z.object({
  topic: z.string(),
  questions: z.array(z.string()),
  answers: z.array(z.string()),
});

const outputSchema = z.object({
  topic: z.string(),
  report: z.string(),
  questions: z.array(z.string()),
  answers: z.array(z.string()),
});

const planStep = createStep({
  id: "plan",
  description: "Decompose the topic into sub-questions",
  inputSchema,
  outputSchema: planSchema,
  execute: async ({ inputData }) =>
    step(
      { id: "plan", title: "Planning sub-questions", detail: inputData.topic },
      async () => {
        const result = await plannerAgent.generate(
          `Goal: ${inputData.topic}\n\nReturn 3-5 sub-questions, one per line.`
        );
        const questions = result.text
          .split("\n")
          .map((line) => line.replace(/^\s*\d+[.)]\s*/, "").trim())
          .filter((line) => line.length > 0)
          .slice(0, 5);

        emitProgress({
          kind: "plan",
          steps: questions.map((q, i) => ({
            id: `q-${i}`,
            title: q,
          })),
        });

        return { topic: inputData.topic, questions };
      }
    ),
});

const researchStep = createStep({
  id: "research",
  description: "Answer each sub-question in parallel",
  inputSchema: planSchema,
  outputSchema: partialsSchema,
  execute: async ({ inputData }) => {
    const { topic, questions } = inputData;

    const answers = await Promise.all(
      questions.map((question, index) =>
        step({ id: `q-${index}`, title: question }, async () => {
          const result = await researcherAgent.generate(
            `Sub-question: ${question}\n\nContext goal: ${topic}\n\nAnswer concisely.`
          );
          return result.text.trim();
        })
      )
    );

    return { topic, questions, answers };
  },
});

const synthesizeStep = createStep({
  id: "synthesize",
  description: "Synthesize partial answers into a final report",
  inputSchema: partialsSchema,
  outputSchema,
  execute: async ({ inputData }) =>
    step({ id: "synthesize", title: "Writing report" }, async () => {
      const { topic, questions, answers } = inputData;
      const partials = questions
        .map((q, i) => `Q: ${q}\nA: ${answers[i]}`)
        .join("\n\n");

      const result = await synthesizerAgent.generate(
        `Goal: ${topic}\n\nPartial answers:\n\n${partials}\n\nWrite a single coherent report that addresses the goal.`
      );

      return { topic, questions, answers, report: result.text.trim() };
    }),
});

export const researchWorkflow = createWorkflow({
  id: "research",
  description: "Multi-agent research: plan, investigate, synthesize.",
  inputSchema,
  outputSchema,
})
  .then(planStep)
  .then(researchStep)
  .then(synthesizeStep)
  .commit();
