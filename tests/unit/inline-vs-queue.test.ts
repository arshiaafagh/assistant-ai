import { describe, expect, it } from "vitest";
import { decideExecutionMode } from "@/lib/agents/inline-vs-queue";
import type { TaskPlan } from "@/lib/agents/plan-schema";

function plan(nodes: TaskPlan["nodes"], terminalNodeId: string): TaskPlan {
  return { version: 1, nodes, terminalNodeId, metadata: {} as TaskPlan["metadata"] };
}

describe("decideExecutionMode", () => {
  it("inlines a single fast tool node (terminal)", () => {
    const p = plan(
      [
        {
          id: "a",
          kind: "tool",
          title: "Research",
          dependsOn: [],
          toolId: "research",
          toolInput: {},
          onFailure: "fail-task",
        },
      ],
      "a"
    );
    expect(decideExecutionMode(p).mode).toBe("inline");
  });

  it("inlines fast tool + terminal synth that depends only on it", () => {
    const p = plan(
      [
        {
          id: "a",
          kind: "tool",
          title: "Sum",
          dependsOn: [],
          toolId: "summarize",
          toolInput: {},
          onFailure: "fail-task",
        },
        {
          id: "syn",
          kind: "synthesize",
          title: "out",
          dependsOn: ["a"],
          role: "synthesizer",
          instructions: "wrap",
          inputRefs: ["a"],
          routingHint: { preferredQualities: [] },
        },
      ],
      "syn"
    );
    expect(decideExecutionMode(p).mode).toBe("inline");
  });

  it("queues plans containing an approval gate", () => {
    const p = plan(
      [
        {
          id: "g",
          kind: "approval-gate",
          title: "g",
          dependsOn: [],
          tier: "browser-use",
          rationale: "r",
          summary: "s",
          guardsNodeId: "a",
        },
        {
          id: "a",
          kind: "tool",
          title: "browse",
          dependsOn: ["g"],
          toolId: "web-automation",
          toolInput: {},
          onFailure: "fail-task",
        },
      ],
      "a"
    );
    expect(decideExecutionMode(p).mode).toBe("queue");
  });

  it("queues multi-node plans", () => {
    const p = plan(
      [
        {
          id: "a",
          kind: "tool",
          title: "x",
          dependsOn: [],
          toolId: "research",
          toolInput: {},
          onFailure: "fail-task",
        },
        {
          id: "b",
          kind: "tool",
          title: "y",
          dependsOn: [],
          toolId: "research",
          toolInput: {},
          onFailure: "fail-task",
        },
        {
          id: "syn",
          kind: "synthesize",
          title: "z",
          dependsOn: ["a", "b"],
          role: "synthesizer",
          instructions: "z",
          inputRefs: ["a", "b"],
          routingHint: { preferredQualities: [] },
        },
      ],
      "syn"
    );
    expect(decideExecutionMode(p).mode).toBe("queue");
  });

  it("queues a slow tool", () => {
    const p = plan(
      [
        {
          id: "a",
          kind: "tool",
          title: "exec",
          dependsOn: [],
          toolId: "code-execution",
          toolInput: {},
          onFailure: "fail-task",
        },
      ],
      "a"
    );
    expect(decideExecutionMode(p).mode).toBe("queue");
  });

  it("queues subagent-only plans", () => {
    const p = plan(
      [
        {
          id: "a",
          kind: "subagent",
          title: "x",
          dependsOn: [],
          role: "researcher",
          instructions: "do",
          allowedToolIds: [],
          inputRefs: [],
          maxToolCalls: 5,
          routingHint: { preferredQualities: [] },
          onFailure: "fail-task",
        },
      ],
      "a"
    );
    expect(decideExecutionMode(p).mode).toBe("queue");
  });
});
