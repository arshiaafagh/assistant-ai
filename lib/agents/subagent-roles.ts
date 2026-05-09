import type { ChatRouterHints } from "@/lib/ai/model-router";
import {
  PROMPT_INJECTION_SYSTEM_NOTE,
  wrapContext,
} from "./prompt-boundary";
import type { SubagentRole } from "./plan-schema";

type RoleSpec = {
  /**
   * Stable identity prompt. Appended with the planner's per-node
   * `instructions` to form the subagent's system prompt.
   */
  basePrompt: string;
  /** Routing hint applied unless the planner overrides it. */
  defaultRoutingHint: ChatRouterHints;
  /** Whether the role is allowed to call any tools at all. */
  toolsAllowed: boolean;
};

export const SUBAGENT_ROLE_SPECS: Record<SubagentRole, RoleSpec> = {
  researcher: {
    basePrompt:
      "You are a research subagent. Your job is to gather concrete facts and links from the available tools and produce a tight, well-cited summary. Do not speculate; if a fact is uncertain, mark it as such. Quote sources verbatim where possible.",
    defaultRoutingHint: {
      taskType: "research",
      preferredQualities: ["agentic", "longContext"],
    },
    toolsAllowed: true,
  },
  writer: {
    basePrompt:
      "You are a writing subagent. Produce clear, concrete prose that follows the user's stated goal and any procedure/style notes provided. Default to plain language; cut filler. Match the requested format exactly.",
    defaultRoutingHint: {
      taskType: "writing",
      preferredQualities: ["fast"],
    },
    toolsAllowed: false,
  },
  "code-reviewer": {
    basePrompt:
      "You are a code-review subagent. Read the provided code and produce a concise findings list ordered by severity. Cite file paths and line numbers. Do not rewrite code unless explicitly asked; suggest, don't impose.",
    defaultRoutingHint: {
      taskType: "code-review",
      preferredQualities: ["reasoning"],
    },
    toolsAllowed: true,
  },
  "data-analyst": {
    basePrompt:
      "You are a data-analysis subagent. Inspect the provided data and produce a numerical answer plus a one-paragraph explanation. Show the calculation. If the data is insufficient, say so explicitly.",
    defaultRoutingHint: {
      taskType: "data-analysis",
      preferredQualities: ["reasoning"],
    },
    toolsAllowed: true,
  },
  "web-operator": {
    basePrompt:
      "You are a web-operator subagent. You have constrained browser-automation access. Operate deterministically: confirm each step's effect before continuing. Never input credentials unless they were explicitly attached to the task. Stop and report on any unexpected page state.",
    defaultRoutingHint: {
      taskType: "browser-automation",
      preferredQualities: ["agentic"],
    },
    toolsAllowed: true,
  },
  synthesizer: {
    basePrompt:
      "You are a terminal synthesizer subagent. You combine outputs from multiple upstream nodes into the task's final answer. Some upstream outputs may be `null` because their nodes failed under a continue-with-null policy — handle those gracefully (note the gap, do not fabricate). Match the requested output format exactly.",
    defaultRoutingHint: {
      taskType: "synthesis",
      preferredQualities: ["reasoning", "longContext"],
    },
    toolsAllowed: false,
  },
};

export function buildSubagentSystemPrompt(args: {
  role: SubagentRole;
  instructions: string;
  goal: string;
  upstreamSummaries?: Array<{
    nodeId: string;
    title: string;
    output: unknown;
  }>;
}): string {
  const spec = SUBAGENT_ROLE_SPECS[args.role];
  const upstreamBlock =
    args.upstreamSummaries && args.upstreamSummaries.length > 0
      ? `\n\nUpstream node outputs:\n${args.upstreamSummaries
          .map((u) => {
            const body =
              u.output === null
                ? "(null — upstream node failed; handle gracefully)"
                : typeof u.output === "string"
                  ? u.output
                  : JSON.stringify(u.output, null, 2);
            return wrapContext(
              { kind: "tool-output", toolId: u.nodeId },
              `[${u.title}]\n${body}`
            );
          })
          .join("\n\n")}`
      : "";

  return [
    spec.basePrompt,
    "",
    PROMPT_INJECTION_SYSTEM_NOTE,
    "",
    `Task goal:\n${wrapContext({ kind: "user-message" }, args.goal)}`,
    "",
    `Per-task instructions:\n${args.instructions}`,
    upstreamBlock,
  ].join("\n");
}
