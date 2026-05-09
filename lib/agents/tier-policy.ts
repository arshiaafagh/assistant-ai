import type { ToolTier } from "@/lib/tools/types";
import type { PlanNode } from "./plan-schema";

export type ToolMap = Map<string, { tier: ToolTier }>;

/**
 * Resolve the tier for a plan node. Tier informs both UI rendering and
 * approval-gate auto-injection (which actually runs in `validatePlan`,
 * but tier policy is the source of truth that the planner should follow).
 *
 * - `tool` nodes: tier comes from the registered tool definition.
 * - `subagent` nodes: subagents themselves are not tier-gated; their
 *   constituent tools are. We return `"hand-authored"` as a baseline; if
 *   a subagent's allowed tools include a `browser-use` tier, the planner
 *   should split that into a separate tool node so the gate can attach.
 * - `synthesize`: pure LLM call, no tools → `"hand-authored"`.
 * - `approval-gate`: returns its declared tier.
 */
export function tierForNode(node: PlanNode, toolMap: ToolMap): ToolTier {
  switch (node.kind) {
    case "tool": {
      const tool = toolMap.get(node.toolId);
      if (!tool) {
        // Unknown tool — treat as the most-restrictive tier so the gate
        // attaches and the dispatcher fails fast on missing tool.
        return "browser-use";
      }
      return tool.tier;
    }
    case "approval-gate":
      return node.tier;
    case "subagent":
      return "hand-authored";
    case "synthesize":
      return "hand-authored";
  }
}

/**
 * Approval rule: tier `"browser-use"` always requires explicit user
 * approval; tier `"cached"` (replay) and `"hand-authored"` auto-run.
 *
 * Future user-type hooks (e.g. trusted-org auto-approval) plug in here.
 */
export function requiresApproval(tier: ToolTier): boolean {
  return tier === "browser-use";
}
