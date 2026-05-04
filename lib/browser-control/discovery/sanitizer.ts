/**
 * Recorded-action sanitizer.
 *
 * Converts the raw RecordedAction list from a Tier 3 run into clean
 * WorkflowSteps, replacing user-specific literal values with {{variable}}
 * placeholders. The result is persisted as a BrowserWorkflow.
 *
 * The AI call identifies which fill/URL values are user-provided inputs vs.
 * static page structure, and produces the variable manifest.
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { config } from "@/lib/browser-control/config";
import type {
  RecordedAction,
  StagehandAction,
} from "@/lib/browser-control/discovery/recorder";
import type { VariableDef, WorkflowStep } from "@/lib/browser-control/types";
import {
  VariableDefSchema,
  WorkflowStepSchema,
} from "@/lib/browser-control/types";
import type { ToolContext } from "@/lib/tools/types";

export type SanitizeResult = {
  steps: WorkflowStep[];
  variables: VariableDef[];
  intentDescription: string;
  targetDomain: string;
  additionalDomains: string[];
};

/**
 * Converts raw recorded actions to workflow steps and infers a variable manifest.
 * Falls back to raw steps (no variable inference) on parse error.
 */
export async function sanitize(args: {
  userGoal: string;
  actions: RecordedAction[];
  ctx: ToolContext;
}): Promise<SanitizeResult> {
  const { userGoal, actions, ctx } = args;

  const rawSteps = convertActions(actions);

  if (rawSteps.length === 0) {
    return {
      steps: [],
      variables: [],
      intentDescription: userGoal,
      targetDomain: "",
      additionalDomains: [],
    };
  }

  const result = await ctx.generateTextWithModelRouter({
    task: {
      taskType: "browser-workflow-sanitization",
      goal: userGoal,
      preferredQualities: ["routing", "classification", "general reasoning"],
      constraints: [
        "return strict JSON",
        "no preamble",
        "replace user-specific literal values with {{variableName}} placeholders",
        "do NOT replace UI labels, button text, or static page structure",
        "variable names must be camelCase, no spaces",
      ],
    },
    prompt: `User goal: "${userGoal}"

Recorded browser steps (JSON):
${JSON.stringify(rawSteps, null, 2)}

Analyze these steps and:
1. Replace user-specific data (names, addresses, prices, dates, descriptions, search terms)
   with {{variableName}} placeholders. Only replace values the USER provided as input,
   not UI labels, navigation destinations, or site structure.
   Fill-step values are most likely to contain user data.
2. Extract the primary registrable domain (e.g. "news.ycombinator.com").
3. List any secondary domains visited.
4. Write a one-sentence description of what this workflow does (present tense).

Return strict JSON:
{
  "steps": [/* steps array with {{variable}} placeholders applied */],
  "variables": [
    { "name": "camelCaseName", "type": "text|number|date", "description": "what this is", "required": true }
  ],
  "intentDescription": "one-sentence description",
  "targetDomain": "domain.com",
  "additionalDomains": []
}

JSON only. No markdown.`,
    temperature: 0,
  });

  try {
    const raw = JSON.parse(result.text) as Record<string, unknown>;
    const steps = z.array(WorkflowStepSchema).parse(raw.steps ?? []);
    const variables = z.array(VariableDefSchema).parse(raw.variables ?? []);
    return {
      steps: steps.slice(0, config.maxStepsPerWorkflow),
      variables,
      intentDescription: String(raw.intentDescription ?? userGoal),
      targetDomain: String(raw.targetDomain ?? ""),
      additionalDomains: Array.isArray(raw.additionalDomains)
        ? (raw.additionalDomains as string[])
        : [],
    };
  } catch {
    return {
      steps: rawSteps.slice(0, config.maxStepsPerWorkflow),
      variables: [],
      intentDescription: userGoal,
      targetDomain: extractDomainFromSteps(rawSteps),
      additionalDomains: [],
    };
  }
}

function convertActions(actions: RecordedAction[]): WorkflowStep[] {
  return actions.map((action) => {
    const id = randomUUID();
    if (action.kind === "navigate") {
      return {
        id,
        type: "navigate" as const,
        url: action.url,
        description: `Navigate to ${action.url}`,
        retries: 0,
      };
    }

    if (action.kind === "act") {
      return convertActAction(id, action.instruction, action.action);
    }

    if (action.kind === "credential_fill") {
      return {
        id,
        type: "credential_fill" as const,
        selector: { primary: action.selector, fallbacks: [] },
        credentialField: action.field,
        customCredentialKey: action.customKey,
        description: `Fill ${action.field} credential for ${action.platform}`,
        retries: 1,
      };
    }

    if (action.kind === "extract") {
      return {
        id,
        type: "extract" as const,
        description: action.instruction,
        outputBinding: action.bindingName,
        retries: 0,
      };
    }

    // tool_call
    return {
      id,
      type: "tool_call" as const,
      toolId: action.toolId,
      toolInput: action.input as Record<string, unknown>,
      outputBinding: action.bindingName,
      description: `Call tool ${action.toolId}`,
      retries: 0,
    };
  });
}

function convertActAction(
  id: string,
  instruction: string,
  stagehandAction: StagehandAction
): WorkflowStep {
  const sel = stagehandAction.selector
    ? {
        primary: stagehandAction.selector,
        fallbacks: [] as string[],
        description: stagehandAction.elementText,
      }
    : undefined;

  if (stagehandAction.action === "navigate") {
    return {
      id,
      type: "navigate" as const,
      url: stagehandAction.value ?? "",
      description: `Navigate to ${stagehandAction.value ?? ""}`,
      retries: 1,
    };
  }

  if (stagehandAction.action === "fill") {
    return {
      id,
      type: "fill" as const,
      selector: sel,
      value: stagehandAction.value ?? null,
      description: instruction,
      retries: 1,
    };
  }

  if (stagehandAction.action === "select") {
    return {
      id,
      type: "select" as const,
      selector: sel,
      value: stagehandAction.value ?? null,
      description: instruction,
      retries: 1,
    };
  }

  // click, press, hover, scroll → click
  return {
    id,
    type: "click" as const,
    selector: sel,
    description: instruction,
    retries: 1,
  };
}

function extractDomainFromSteps(steps: WorkflowStep[]): string {
  const navStep = steps.find((s) => s.type === "navigate" && s.url);
  if (!navStep?.url) {
    return "";
  }
  try {
    return new URL(navStep.url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
