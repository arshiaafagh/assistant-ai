import { describe, expect, it } from "vitest";
import type { PlanNode } from "@/lib/agents/plan-schema";
import {
  requiresApproval,
  tierForNode,
  type ToolMap,
} from "@/lib/agents/tier-policy";

const map: ToolMap = new Map([
  ["research", { tier: "hand-authored" }],
  ["summarize", { tier: "hand-authored" }],
  ["web-automation", { tier: "browser-use" }],
  ["replay-something", { tier: "cached" }],
]);

describe("tierForNode", () => {
  it("returns the tool's tier for tool nodes", () => {
    const node: PlanNode = {
      id: "x",
      kind: "tool",
      title: "t",
      dependsOn: [],
      toolId: "research",
      toolInput: {},
      onFailure: "fail-task",
    };
    expect(tierForNode(node, map)).toBe("hand-authored");
  });

  it("returns browser-use for unknown tool ids (fail-safe)", () => {
    const node: PlanNode = {
      id: "x",
      kind: "tool",
      title: "t",
      dependsOn: [],
      toolId: "ghost",
      toolInput: {},
      onFailure: "fail-task",
    };
    expect(tierForNode(node, map)).toBe("browser-use");
  });

  it("returns the gate's declared tier for approval-gate nodes", () => {
    const node: PlanNode = {
      id: "g",
      kind: "approval-gate",
      title: "g",
      dependsOn: [],
      tier: "browser-use",
      rationale: "x",
      summary: "y",
      guardsNodeId: "n",
    };
    expect(tierForNode(node, map)).toBe("browser-use");
  });

  it("returns hand-authored for subagent and synthesize nodes", () => {
    const sub: PlanNode = {
      id: "s",
      kind: "subagent",
      title: "s",
      dependsOn: [],
      role: "researcher",
      instructions: "do x",
      allowedToolIds: [],
      inputRefs: [],
      maxToolCalls: 5,
      routingHint: { preferredQualities: [] },
      onFailure: "fail-task",
    };
    const syn: PlanNode = {
      id: "syn",
      kind: "synthesize",
      title: "x",
      dependsOn: [],
      role: "synthesizer",
      instructions: "y",
      inputRefs: [],
      routingHint: { preferredQualities: [] },
    };
    expect(tierForNode(sub, map)).toBe("hand-authored");
    expect(tierForNode(syn, map)).toBe("hand-authored");
  });
});

describe("requiresApproval", () => {
  it("gates tier browser-use", () => {
    expect(requiresApproval("browser-use")).toBe(true);
  });
  it("does not gate hand-authored or cached", () => {
    expect(requiresApproval("hand-authored")).toBe(false);
    expect(requiresApproval("cached")).toBe(false);
  });
});
