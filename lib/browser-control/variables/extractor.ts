/**
 * AI extraction agent for workflow variables.
 *
 * Takes the user's goal and the variable manifest, and returns a name→value
 * mapping for all text/number/date variables. A single LLM call handles all
 * variables at once — not N separate calls.
 *
 * Credential and file variables are NOT handled here — see resolver.ts.
 */

import type { VariableDef } from "@/lib/browser-control/types";
import type { ToolContext } from "@/lib/tools/types";

type VariableType = VariableDef["type"];

export type ExtractionResult = {
  resolved: Record<string, unknown>;
  missing: string[];
};

export async function extractVariables(args: {
  userGoal: string;
  variables: VariableDef[];
  ctx: ToolContext;
}): Promise<ExtractionResult> {
  const { userGoal, variables, ctx } = args;

  const targetVars = variables.filter(
    (v) =>
      v.type !== "credential" && v.type !== "file" && v.type !== "fileArray"
  );

  if (targetVars.length === 0) {
    return { resolved: {}, missing: [] };
  }

  const result = await ctx.generateTextWithModelRouter({
    task: {
      taskType: "browser-variable-extraction",
      goal: userGoal,
      preferredQualities: ["routing", "classification", "general reasoning"],
      constraints: [
        "return strict JSON",
        "no preamble",
        "use null for missing",
      ],
    },
    prompt: `User goal: "${userGoal}"

Extract the following variables from the goal. Use null for any variable that cannot be confidently extracted.

Variables:
${targetVars
  .map(
    (v) =>
      `- ${v.name} (${v.type}): ${v.description}${v.required ? " [required]" : ""}`
  )
  .join("\n")}

Return JSON: { "varName": value | null, ... }
For dates, use ISO 8601 (YYYY-MM-DD).
For numbers, use bare numbers (no commas, no currency symbols).
For text, use the most direct extraction without paraphrasing.

JSON only. No markdown.`,
    temperature: 0,
  });

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(result.text) as Record<string, unknown>;
  } catch {
    parsed = {};
  }

  const resolved: Record<string, unknown> = {};
  const missing: string[] = [];

  for (const v of targetVars) {
    const val = parsed[v.name];
    if (val === null || val === undefined) {
      if (v.required) {
        missing.push(v.name);
      }
    } else {
      resolved[v.name] = coerceType(val, v.type);
    }
  }

  return { resolved, missing };
}

function coerceType(value: unknown, type: VariableType): unknown {
  if (type === "number") {
    const n = typeof value === "number" ? value : Number(value);
    if (Number.isNaN(n)) {
      throw new Error(`Cannot coerce to number: ${value}`);
    }
    return n;
  }
  if (type === "date") {
    const d = new Date(String(value));
    if (Number.isNaN(d.getTime())) {
      throw new Error(`Cannot coerce to date: ${value}`);
    }
    return d.toISOString().slice(0, 10);
  }
  return String(value);
}
