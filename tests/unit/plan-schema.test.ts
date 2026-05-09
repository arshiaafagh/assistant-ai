import { describe, expect, it } from "vitest";
import {
  toGenerations,
  validatePlan,
} from "@/lib/agents/plan-schema";

function basicPlan(overrides: Record<string, unknown> = {}): unknown {
  return {
    version: 1,
    nodes: [
      {
        id: "a",
        kind: "tool",
        title: "Search",
        dependsOn: [],
        toolId: "research",
        toolInput: { query: "x" },
      },
      {
        id: "b",
        kind: "synthesize",
        title: "Combine",
        dependsOn: ["a"],
        instructions: "Combine inputs",
        inputRefs: ["a"],
      },
    ],
    terminalNodeId: "b",
    metadata: {},
    ...overrides,
  };
}

describe("validatePlan", () => {
  it("accepts a minimal valid plan", () => {
    const result = validatePlan(basicPlan());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.nodes).toHaveLength(2);
      expect(result.plan.terminalNodeId).toBe("b");
    }
  });

  it("rejects duplicate node ids", () => {
    const bad = basicPlan({
      nodes: [
        {
          id: "a",
          kind: "tool",
          title: "x",
          dependsOn: [],
          toolId: "research",
          toolInput: {},
        },
        {
          id: "a",
          kind: "synthesize",
          title: "y",
          dependsOn: ["a"],
          instructions: "z",
          inputRefs: [],
        },
      ],
      terminalNodeId: "a",
    } as Record<string, unknown>);
    const result = validatePlan(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.code === "duplicate-id")).toBe(true);
    }
  });

  it("rejects missing dependencies", () => {
    const bad = basicPlan({
      nodes: [
        {
          id: "a",
          kind: "tool",
          title: "x",
          dependsOn: ["nope"],
          toolId: "research",
          toolInput: {},
        },
        {
          id: "b",
          kind: "synthesize",
          title: "y",
          dependsOn: ["a"],
          instructions: "z",
          inputRefs: [],
        },
      ],
    } as Record<string, unknown>);
    const result = validatePlan(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.code === "missing-dep")).toBe(true);
    }
  });

  it("rejects cycles", () => {
    const bad = basicPlan({
      nodes: [
        {
          id: "a",
          kind: "tool",
          title: "x",
          dependsOn: ["b"],
          toolId: "research",
          toolInput: {},
        },
        {
          id: "b",
          kind: "synthesize",
          title: "y",
          dependsOn: ["a"],
          instructions: "z",
          inputRefs: [],
        },
      ],
    } as Record<string, unknown>);
    const result = validatePlan(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.code === "cycle")).toBe(true);
    }
  });

  it("rejects unknown terminal", () => {
    const bad = basicPlan({ terminalNodeId: "ghost" } as Record<string, unknown>);
    const result = validatePlan(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.code === "unknown-terminal")).toBe(
        true
      );
    }
  });

  it("rejects synth nodes that have downstream dependents", () => {
    const bad = basicPlan({
      nodes: [
        {
          id: "syn",
          kind: "synthesize",
          title: "premature",
          dependsOn: [],
          instructions: "do x",
          inputRefs: [],
        },
        {
          id: "after",
          kind: "tool",
          title: "after",
          dependsOn: ["syn"],
          toolId: "research",
          toolInput: {},
        },
      ],
      terminalNodeId: "after",
    } as Record<string, unknown>);
    const result = validatePlan(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.errors.some((e) => e.code === "synth-must-be-terminal-only")
      ).toBe(true);
    }
  });

  it("auto-injects approval-gate before any web-automation tool node", () => {
    const plan = basicPlan({
      nodes: [
        {
          id: "browse",
          kind: "tool",
          title: "Open page",
          dependsOn: [],
          toolId: "web-automation",
          toolInput: { url: "https://example.com" },
        },
        {
          id: "syn",
          kind: "synthesize",
          title: "result",
          dependsOn: ["browse"],
          instructions: "wrap up",
          inputRefs: ["browse"],
        },
      ],
      terminalNodeId: "syn",
    } as Record<string, unknown>);

    const result = validatePlan(plan);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const gates = result.plan.nodes.filter(
        (n) => n.kind === "approval-gate"
      );
      expect(gates).toHaveLength(1);
      const gate = gates[0];
      expect(gate?.kind).toBe("approval-gate");
      if (gate && gate.kind === "approval-gate") {
        expect(gate.guardsNodeId).toBe("browse");
        expect(gate.tier).toBe("browser-use");
      }
      const browse = result.plan.nodes.find((n) => n.id === "browse");
      expect(browse?.dependsOn[0]).toBe(gate?.id);
    }
  });

  it("does NOT inject a second gate when one already exists", () => {
    const plan = basicPlan({
      nodes: [
        {
          id: "manual-gate",
          kind: "approval-gate",
          title: "manual",
          dependsOn: [],
          tier: "browser-use",
          rationale: "user said so",
          summary: "browse stuff",
          guardsNodeId: "browse",
        },
        {
          id: "browse",
          kind: "tool",
          title: "Open page",
          dependsOn: ["manual-gate"],
          toolId: "web-automation",
          toolInput: {},
        },
      ],
      terminalNodeId: "browse",
    } as Record<string, unknown>);
    const result = validatePlan(plan);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const gates = result.plan.nodes.filter(
        (n) => n.kind === "approval-gate"
      );
      expect(gates).toHaveLength(1);
    }
  });

  it("rejects nodes count > 40", () => {
    const nodes = Array.from({ length: 41 }, (_, i) => ({
      id: `n${i}`,
      kind: "tool" as const,
      title: `t${i}`,
      dependsOn: i === 0 ? [] : [`n${i - 1}`],
      toolId: "research",
      toolInput: {},
    }));
    const result = validatePlan(basicPlan({ nodes, terminalNodeId: "n40" }));
    expect(result.ok).toBe(false);
  });
});

describe("toGenerations", () => {
  it("topo-sorts independent nodes into one generation", () => {
    const plan = validatePlan(
      basicPlan({
        nodes: [
          {
            id: "a",
            kind: "tool",
            title: "A",
            dependsOn: [],
            toolId: "research",
            toolInput: {},
          },
          {
            id: "b",
            kind: "tool",
            title: "B",
            dependsOn: [],
            toolId: "research",
            toolInput: {},
          },
          {
            id: "syn",
            kind: "synthesize",
            title: "S",
            dependsOn: ["a", "b"],
            instructions: "x",
            inputRefs: ["a", "b"],
          },
        ],
        terminalNodeId: "syn",
      } as Record<string, unknown>)
    );
    if (!plan.ok) {
      throw new Error("plan invalid");
    }
    const gens = toGenerations(plan.plan);
    expect(gens).toHaveLength(2);
    const first = gens[0] ?? [];
    const second = gens[1] ?? [];
    expect(first.map((n) => n.id).sort()).toEqual(["a", "b"]);
    expect(second.map((n) => n.id)).toEqual(["syn"]);
  });
});
