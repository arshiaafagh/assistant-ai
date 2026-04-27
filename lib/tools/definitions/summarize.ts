import { z } from "zod";
import type { Tool } from "../types";

// A simple, single-step tool. No Mastra. Use this template when a tool
// needs no orchestration — one model call, one result.

export const summarizeTool: Tool<
  z.ZodObject<{
    text: z.ZodString;
    style: z.ZodOptional<z.ZodEnum<["bullets", "paragraph"]>>;
  }>
> = {
  id: "summarize",
  name: "Summarize",
  description: "Summarize a chunk of text into a brief overview.",
  whenToUse:
    "Use when the user provides a long passage and asks for a summary, recap, or key points.",
  category: "writing",
  tier: "hand-authored",
  inputSchema: z.object({
    text: z.string().min(1).describe("The text to summarize"),
    style: z
      .enum(["bullets", "paragraph"])
      .optional()
      .describe("Output format. Defaults to bullets."),
  }),
  execute: ({ text, style = "bullets" }, ctx) =>
    ctx.step({ id: "summarize", title: "Summarizing text" }, async () => {
      const { model, text: summary } = await ctx.generateTextWithModelRouter({
        task: {
          taskType: "summarization",
          goal: `Summarize ${text.length} characters of user-provided text.`,
          preferredQualities: [
            "short summaries",
            "classification",
            "synthesis",
          ],
          constraints: [`output style: ${style}`],
        },
        prompt:
          style === "bullets"
            ? `Summarize the following text as 3-6 short bullet points. No preamble.\n\n${text}`
            : `Summarize the following text in a single short paragraph. No preamble.\n\n${text}`,
      });

      return { model: model.id, summary, style };
    }),
};
