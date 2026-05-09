import "server-only";

import { generateObject, generateText, NoObjectGeneratedError } from "ai";
import {
  type ChatRouterHints,
  extractJsonObject,
  type ModelCatalogEntry,
  type ModelUsage,
  selectModelForTask,
} from "@/lib/ai/model-router";
import { getLanguageModel } from "@/lib/ai/providers";
import { getToolCatalogPrompt } from "@/lib/tools/registry";
import type { ToolInputFile } from "@/lib/tools/types";
import {
  PROMPT_INJECTION_SYSTEM_NOTE,
  wrapContext,
} from "./prompt-boundary";
import {
  PlanMetadataSchema,
  SUBAGENT_ROLES,
  type TaskPlan,
  TaskPlanSchema,
  validatePlan,
} from "./plan-schema";
import { SUBAGENT_ROLE_SPECS } from "./subagent-roles";

export type PlanTaskInput = {
  goal: string;
  recentFiles?: ToolInputFile[];
  user: { id: string };
  routerHints?: ChatRouterHints;
  /**
   * Org-procedure matches resolved by the org-procedures sibling feature.
   * No-op default; reserved per PLAN.md §7.6 so P9 wires in without
   * refactor.
   */
  procedures?: ProcedureMatch[];
};

export type ProcedureMatch = {
  id: string;
  slug: string;
  body: string;
};

export type PlanTaskResult = {
  plan: TaskPlan;
  routedModelId: string;
  usage: ModelUsage;
};

const PLANNER_TASK_TYPE = "planning";

/**
 * Build the system prompt for the planner. Pure function so it's testable
 * and easy to snapshot.
 */
export function buildPlannerSystemPrompt(args: {
  goal: string;
  recentFiles: ToolInputFile[];
  procedures: ProcedureMatch[];
}): string {
  const toolCatalog = getToolCatalogPrompt();

  const roleCatalog = SUBAGENT_ROLES.map((r) => {
    const spec = SUBAGENT_ROLE_SPECS[r];
    return `- ${r}${spec.toolsAllowed ? "" : " (no tools)"}: ${spec.basePrompt.split(".")[0]}.`;
  }).join("\n");

  const filesBlock =
    args.recentFiles.length === 0
      ? ""
      : `\n\nRecent user files (use as inputs where relevant):\n${args.recentFiles
          .map((f) => `- ${f.name} (${f.mediaType})`)
          .join("\n")}`;

  const proceduresBlock =
    args.procedures.length === 0
      ? ""
      : `\n\nOrg procedures:\n${args.procedures
          .map((p) =>
            wrapContext(
              { kind: "org-procedures", trusted: true },
              `<procedure id="${p.slug}">\n${p.body}\n</procedure>`
            )
          )
          .join("\n\n")}`;

  return [
    `You are the task planner for a durable agentic platform. Given a user goal, produce a JSON plan that decomposes the goal into a directed acyclic graph (DAG) of nodes.`,
    "",
    `Output schema (strict): {
  "version": 1,
  "nodes": [PlanNode, ...],
  "terminalNodeId": "<id of the final node whose output is the result>",
  "metadata": {}
}

Each PlanNode is one of:
- {"id":string, "kind":"tool", "title":string, "dependsOn":string[], "toolId":string, "toolInput":object, "onFailure":"fail-task"|"continue-with-null"}
- {"id":string, "kind":"subagent", "title":string, "dependsOn":string[], "role":SubagentRole, "instructions":string, "allowedToolIds":string[], "inputRefs":string[], "maxToolCalls":number, "routingHint":{taskType?:string,preferredQualities?:string[]}, "onFailure":"fail-task"|"continue-with-null"}
- {"id":string, "kind":"approval-gate", "title":string, "dependsOn":string[], "tier":"hand-authored"|"cached"|"browser-use", "rationale":string, "summary":string, "guardsNodeId":string}
- {"id":string, "kind":"synthesize", "title":string, "dependsOn":string[], "role":"synthesizer", "instructions":string, "inputRefs":string[], "routingHint":{taskType?:string,preferredQualities?:string[]}}`,
    "",
    `Hard rules:
1. Plan must be a DAG (no cycles).
2. Plan must contain exactly one terminal node whose id matches terminalNodeId. The terminal node should usually be a 'synthesize' node.
3. Use the smallest plan that solves the goal. Prefer single tool calls over subagent fan-out for simple tasks.
4. Set onFailure='continue-with-null' only on sibling fan-out subagents/tools whose absence the synthesizer can survive. Default to 'fail-task'.
5. Tool nodes calling 'web-automation' will have an approval-gate auto-injected; do not add one yourself.
6. For complex research, prefer fan-out subagents (role:'researcher') feeding a synthesizer. Each subagent should have a focused 'instructions' string.
7. ${PROMPT_INJECTION_SYSTEM_NOTE}`,
    "",
    `Subagent roles:\n${roleCatalog}`,
    "",
    `${toolCatalog}`,
    filesBlock,
    proceduresBlock,
    "",
    `User goal:\n${wrapContext({ kind: "user-message" }, args.goal)}`,
  ].join("\n");
}

/**
 * Generate a TaskPlan for a goal. Tries `generateObject` with the strict
 * zod schema first; on parse/validation failure falls back to JSON
 * extraction from `generateText`.
 */
export async function planTask(input: PlanTaskInput): Promise<PlanTaskResult> {
  const recentFiles = input.recentFiles ?? [];
  const procedures = input.procedures ?? [];

  const model = await selectModelForTask({
    toolId: "planner",
    taskType: PLANNER_TASK_TYPE,
    goal: input.goal,
    preferredQualities: input.routerHints?.preferredQualities ?? [
      "agentic",
      "reasoning",
    ],
  });

  const systemPrompt = buildPlannerSystemPrompt({
    goal: input.goal,
    recentFiles,
    procedures,
  });

  console.log("[PLANNER] generating plan", {
    model: model.id,
    goalChars: input.goal.length,
    recentFiles: recentFiles.length,
    procedures: procedures.length,
  });

  // Try structured output first.
  try {
    const result = await generateObject({
      model: getLanguageModel(model.id),
      schema: TaskPlanSchema,
      schemaName: "TaskPlan",
      schemaDescription:
        "DAG plan for a durable agentic task. version=1, nodes 1..40, single terminalNodeId.",
      system: systemPrompt,
      prompt: `Plan the task. Return ONLY the JSON object that matches the TaskPlan schema.`,
      temperature: 0,
    });
    const planWithMeta = applyMetadata(result.object, recentFiles, input.routerHints);
    const validated = validatePlan(planWithMeta);
    if (validated.ok) {
      return {
        plan: validated.plan,
        routedModelId: model.id,
        usage: extractUsage(result.usage),
      };
    }
    console.warn("[PLANNER] generateObject produced invalid plan", {
      errors: validated.errors,
    });
  } catch (error) {
    if (!(error instanceof NoObjectGeneratedError)) {
      console.warn(
        "[PLANNER] generateObject failed; falling back to text+JSON",
        { err: error instanceof Error ? error.message : String(error) }
      );
    }
  }

  // Fallback: free-text generation, JSON-extract, validate.
  const fallback = await generateText({
    model: getLanguageModel(model.id),
    system: systemPrompt,
    prompt:
      'Plan the task. Return ONLY a JSON object matching the TaskPlan schema. No prose, no markdown fences.',
    temperature: 0,
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(fallback.text));
  } catch (error) {
    throw new Error(
      `Planner produced unparseable output: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const planWithMeta = applyMetadata(parsed, recentFiles, input.routerHints);
  const validated = validatePlan(planWithMeta);
  if (!validated.ok) {
    throw new Error(
      `Planner produced invalid plan: ${validated.errors
        .map((e) => `${e.code}:${e.message}`)
        .join("; ")}`
    );
  }

  return {
    plan: validated.plan,
    routedModelId: model.id,
    usage: extractGenericUsage(fallback.usage),
  };
}

function applyMetadata(
  raw: unknown,
  recentFiles: ToolInputFile[],
  routerHints: ChatRouterHints | undefined
): unknown {
  if (typeof raw !== "object" || raw === null) {
    return raw;
  }
  const merged = {
    ...(raw as Record<string, unknown>),
    metadata: PlanMetadataSchema.parse({
      recentFiles: recentFiles.map((f) => ({
        name: f.name,
        url: f.url,
        mediaType: f.mediaType,
      })),
      routerHints: {
        ...(routerHints?.taskType ? { taskType: routerHints.taskType } : {}),
        preferredQualities: routerHints?.preferredQualities ?? [],
      },
    }),
  };
  return merged;
}

function extractUsage(usage: unknown): ModelUsage {
  return extractGenericUsage(usage);
}

function extractGenericUsage(usage: unknown): ModelUsage {
  if (typeof usage !== "object" || usage === null) {
    return { promptTokens: 0, completionTokens: 0 };
  }
  const u = usage as Record<string, unknown>;
  const promptTokens = numberOrZero(
    u.inputTokens ?? u.promptTokens ?? u.input_tokens
  );
  const completionTokens = numberOrZero(
    u.outputTokens ?? u.completionTokens ?? u.output_tokens
  );
  return { promptTokens, completionTokens };
}

function numberOrZero(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

// Re-export catalog model entry shape for callers.
export type { ModelCatalogEntry };
