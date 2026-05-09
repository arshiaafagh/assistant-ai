import { describe, expect, it } from "vitest";
import { __internal } from "@/lib/inngest/functions/runTask";

describe("runTask internals", () => {
  it("extractRecentFiles tolerates missing/invalid plan shapes", () => {
    expect(__internal.extractRecentFiles(null)).toEqual([]);
    expect(__internal.extractRecentFiles(undefined)).toEqual([]);
    expect(__internal.extractRecentFiles("string")).toEqual([]);
    expect(__internal.extractRecentFiles({})).toEqual([]);
    expect(__internal.extractRecentFiles({ metadata: 5 })).toEqual([]);
  });

  it("extractRecentFiles passes through valid file rows", () => {
    const out = __internal.extractRecentFiles({
      metadata: {
        recentFiles: [
          { name: "a.pdf", url: "blob://a", mediaType: "application/pdf" },
          { name: "b.csv", url: "blob://b", mediaType: "text/csv" },
        ],
      },
    });
    expect(out).toHaveLength(2);
    expect(out[0]?.name).toBe("a.pdf");
  });

  it("extractRecentFiles drops malformed rows", () => {
    const out = __internal.extractRecentFiles({
      metadata: {
        recentFiles: [
          { name: "a.pdf", url: "blob://a", mediaType: "application/pdf" },
          { name: "missing-url", mediaType: "text/csv" },
          { name: 123, url: "blob://c", mediaType: "x" },
        ],
      },
    });
    expect(out).toHaveLength(1);
  });

  it("nodeFailurePolicy reads onFailure for tool/subagent and defaults gates/synth to fail-task", () => {
    expect(
      __internal.nodeFailurePolicy({
        id: "t",
        kind: "tool",
        title: "x",
        dependsOn: [],
        toolId: "research",
        toolInput: {},
        onFailure: "continue-with-null",
      })
    ).toBe("continue-with-null");

    expect(
      __internal.nodeFailurePolicy({
        id: "g",
        kind: "approval-gate",
        title: "g",
        dependsOn: [],
        tier: "browser-use",
        rationale: "x",
        summary: "y",
        guardsNodeId: "n",
      })
    ).toBe("fail-task");

    expect(
      __internal.nodeFailurePolicy({
        id: "syn",
        kind: "synthesize",
        title: "s",
        dependsOn: [],
        role: "synthesizer",
        instructions: "x",
        inputRefs: [],
        routingHint: { preferredQualities: [] },
      })
    ).toBe("fail-task");
  });
});
