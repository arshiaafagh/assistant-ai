import { z } from "zod";
import { runWebAutomation } from "@/lib/browser-control";
import type { Tool } from "../types";

/**
 * Web automation catalog tool — thin wrapper over lib/browser-control/.
 * All execution logic lives in that package; this file is registry glue only.
 */
export const webAutomationTool: Tool<
  z.ZodObject<{
    goal: z.ZodString;
    targetHints: z.ZodOptional<z.ZodArray<z.ZodString>>;
  }>
> = {
  id: "web-automation",
  name: "Web automation",
  description:
    "Executes tasks on websites: logs in, navigates, fills forms, uploads files, downloads results. Learns reusable workflows over time.",
  whenToUse:
    "Use when the user asks OI to perform a task on a specific website or platform that requires opening a browser. Examples: 'log into X and submit Y', 'upload Z to portal A', 'order N from store B', 'check status on dashboard C'. Do NOT use for general research or pulling content from public pages — use the research tool for that. Do NOT use when the user is asking how to do something themselves.",
  category: "automation",
  tier: "browser-use",
  inputSchema: z.object({
    goal: z
      .string()
      .min(1)
      .describe(
        "The task to execute, written as a directive. Include the target website or platform and any data the task needs. Do NOT include credentials — the system manages those separately."
      ),
    targetHints: z
      .array(z.string())
      .optional()
      .describe(
        "Optional hints about the target platform when the goal is ambiguous, e.g. ['trapmls.com'] or ['quickbooks online']."
      ),
  }),
  execute: (input, ctx) => {
    return runWebAutomation(input, ctx);
  },
};
