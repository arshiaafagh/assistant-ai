/**
 * Top-level variable resolver.
 *
 * Orchestrates extraction from:
 * 1. ctx.recentFiles — for file/fileArray variables.
 * 2. AI extraction — for text/number/date variables from the user's goal.
 * 3. User prompt — emits user-input-required for anything still missing.
 *    (Phase 2: event emitted but not awaited — full await added in Phase 3.)
 *
 * Credential variables are a pre-flight check only. The vault and injector
 * are Phase 3 concerns; here we skip them so Phase 2 public-site workflows work.
 */

import type { VariableDef } from "@/lib/browser-control/types";
import { extractVariables } from "@/lib/browser-control/variables/extractor";
import type { ToolContext, ToolInputFile } from "@/lib/tools/types";

/** Resolved variable map: name → value, ready for interpolation into step fields. */
export type ResolvedVariables = Record<string, unknown>;

export async function resolveVariables(args: {
  workflow: { variables: VariableDef[]; targetDomain: string };
  userGoal: string;
  ctx: ToolContext;
}): Promise<ResolvedVariables> {
  const { workflow, userGoal, ctx } = args;

  // 1. Match files for file/fileArray variables.
  const fileResolved: Record<string, unknown> = {};
  const fileMissing: string[] = [];

  for (const v of workflow.variables) {
    if (v.type !== "file" && v.type !== "fileArray") {
      continue;
    }
    const matched = matchFiles(v, ctx.recentFiles);
    if (matched.length === 0 && v.required) {
      fileMissing.push(v.name);
    } else if (matched.length > 0) {
      fileResolved[v.name] = v.type === "file" ? matched[0] : matched;
    }
  }

  // 2. Extract text/number/date variables from the user's goal.
  const { resolved: extracted, missing: extractedMissing } =
    await extractVariables({
      userGoal,
      variables: workflow.variables,
      ctx,
    });

  // 3. Combine missing lists (skip credential variables — Phase 3).
  const missing = [...fileMissing, ...extractedMissing].filter((name) => {
    const v = workflow.variables.find((v2) => v2.name === name);
    return v && v.type !== "credential";
  });

  // 4. If anything required is missing, emit user-input-required and continue
  //    with partial resolution. Full blocking prompt added in Phase 3.
  if (missing.length > 0) {
    const missingVars = workflow.variables.filter((v) =>
      missing.includes(v.name)
    );
    ctx.emit({
      kind: "user-input-required",
      runId: ctx.runId,
      fields: missingVars.map((v) => ({
        name: v.name,
        type: v.type as
          | "text"
          | "number"
          | "date"
          | "file"
          | "fileArray"
          | "credential",
        label: v.description,
        required: v.required,
      })),
    });
  }

  return { ...fileResolved, ...extracted };
}

function matchFiles(
  variable: VariableDef,
  available: ToolInputFile[]
): ToolInputFile[] {
  if (available.length === 0) {
    return [];
  }
  if (variable.type === "file") {
    return available.slice(0, 1);
  }
  if (variable.type === "fileArray") {
    return available;
  }
  return [];
}
