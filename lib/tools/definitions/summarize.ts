import { generateText } from "ai";
import { z } from "zod";
import { getLanguageModel } from "@/lib/ai/providers";
import { step } from "../runtime";
import type { Skill } from "../types";

// A simple, single-step skill. No Mastra. Use this template when a skill
// needs no orchestration — one model call, one result.

export const summarizeSkill: Skill<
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
    step({ id: "summarize", title: "Summarizing text" }, async () => {
      const { text: summary } = await generateText({
        model: getLanguageModel(ctx.modelId),
        prompt:
          style === "bullets"
            ? `Summarize the following text as 3-6 short bullet points. No preamble.\n\n${text}`
            : `Summarize the following text in a single short paragraph. No preamble.\n\n${text}`,
      });

      return { summary, style };
    }),
};
