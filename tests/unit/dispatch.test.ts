import { describe, expect, it } from "vitest";
import { resolveInput } from "@/lib/agents/dispatch";
import type { ToolNode } from "@/lib/agents/plan-schema";

function toolNode(input: Record<string, unknown>): ToolNode {
  return {
    id: "n",
    kind: "tool",
    title: "t",
    dependsOn: [],
    toolId: "research",
    toolInput: input,
    onFailure: "fail-task",
  };
}

describe("resolveInput", () => {
  it("passes literals through unchanged", () => {
    const upstream = new Map<string, unknown>();
    const out = resolveInput(toolNode({ q: "hello", n: 5 }), upstream);
    expect(out).toEqual({ q: "hello", n: 5 });
  });

  it("resolves $ref to upstream node output", () => {
    const upstream = new Map<string, unknown>([["search", "result-text"]]);
    const out = resolveInput(
      toolNode({ q: { $ref: "search" }, page: 1 }),
      upstream
    );
    expect(out).toEqual({ q: "result-text", page: 1 });
  });

  it("resolves $ref nested inside arrays", () => {
    const upstream = new Map<string, unknown>([["a", "x"], ["b", "y"]]);
    const out = resolveInput(
      toolNode({
        items: [{ $ref: "a" }, { $ref: "b" }, "literal"],
      }),
      upstream
    );
    expect(out).toEqual({ items: ["x", "y", "literal"] });
  });

  it("throws on unresolvable $ref", () => {
    const upstream = new Map<string, unknown>();
    expect(() =>
      resolveInput(toolNode({ q: { $ref: "ghost" } }), upstream)
    ).toThrow(/unresolved upstream ref/);
  });
});
