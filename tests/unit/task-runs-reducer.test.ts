import { describe, expect, it } from "vitest";
import {
  applyTaskEvent,
  initTaskRunState,
  type TaskRunState,
} from "@/lib/agents/task-runs-reducer";
import type { TaskPlan } from "@/lib/agents/plan-schema";
import type { TaskEvent } from "@/lib/db/schema";

const sampleGoal = "Find 3 arXiv papers and summarize.";

const samplePlan = {
  version: 1 as const,
  nodes: [
    {
      id: "n1",
      kind: "tool" as const,
      title: "Search arXiv",
      dependsOn: [],
      toolId: "research",
      toolInput: { q: "state space LLMs" },
      onFailure: "fail-task" as const,
    },
    {
      id: "n2",
      kind: "synthesize" as const,
      title: "Synthesize summary",
      dependsOn: ["n1"],
      role: "synthesizer" as const,
      instructions: "Combine into one paragraph.",
      inputRefs: ["n1"],
      maxToolCalls: 1,
    },
  ],
  terminalNodeId: "n2",
  metadata: {},
} as unknown as TaskPlan;

function makeEvent(seq: number, kind: string, payload: unknown): TaskEvent {
  return {
    id: `evt-${seq}`,
    taskId: "task-1",
    seq,
    kind,
    payload,
    createdAt: new Date(),
  } as TaskEvent;
}

describe("initTaskRunState", () => {
  it("seeds a pending task with empty steps and lastSeq=0", () => {
    const s = initTaskRunState({
      taskId: "task-1",
      goal: sampleGoal,
      status: "pending",
      plan: null,
    });
    expect(s.status).toBe("pending");
    expect(s.goal).toBe(sampleGoal);
    expect(Object.keys(s.steps)).toHaveLength(0);
    expect(s.generationOrder).toEqual([]);
    expect(s.approvalGate).toBeNull();
    expect(s.lastSeq).toBe(0);
  });

  it("seeds steps when an initial plan is provided", () => {
    const s = initTaskRunState({
      taskId: "task-1",
      goal: sampleGoal,
      status: "running",
      plan: samplePlan,
    });
    expect(s.generationOrder).toEqual([["n1"], ["n2"]]);
    expect(s.steps.n1.status).toBe("pending");
    expect(s.steps.n2.status).toBe("pending");
  });
});

describe("applyTaskEvent", () => {
  function freshState(): TaskRunState {
    return initTaskRunState({
      taskId: "task-1",
      goal: sampleGoal,
      status: "pending",
      plan: null,
    });
  }

  it("ignores out-of-order events (seq <= lastSeq)", () => {
    const s = applyTaskEvent(
      { ...freshState(), lastSeq: 5 },
      makeEvent(3, "task-status", { status: "running" })
    );
    expect(s.lastSeq).toBe(5);
    expect(s.status).toBe("pending");
  });

  it("ignores duplicate seq", () => {
    const s1 = applyTaskEvent(
      freshState(),
      makeEvent(1, "task-status", { status: "running" })
    );
    expect(s1.lastSeq).toBe(1);
    const s2 = applyTaskEvent(
      s1,
      makeEvent(1, "task-status", { status: "completed" })
    );
    expect(s2).toBe(s1);
  });

  it("seeds plan + generationOrder + pending steps from task-plan event", () => {
    const s = applyTaskEvent(
      freshState(),
      makeEvent(1, "task-plan", { plan: samplePlan, modelId: "m1" })
    );
    expect(s.plan).toEqual(samplePlan);
    expect(s.generationOrder).toEqual([["n1"], ["n2"]]);
    expect(s.steps.n1.status).toBe("pending");
    expect(s.steps.n1.kind).toBe("tool");
    expect(s.steps.n1.title).toBe("Search arXiv");
  });

  it("flips a step to running on task-step-started", () => {
    let s = applyTaskEvent(
      freshState(),
      makeEvent(1, "task-plan", { plan: samplePlan, modelId: "m1" })
    );
    s = applyTaskEvent(
      s,
      makeEvent(2, "task-step-started", {
        nodeId: "n1",
        kind: "tool",
        title: "Search arXiv",
      })
    );
    expect(s.steps.n1.status).toBe("running");
    expect(s.steps.n1.startedAt).toBeGreaterThan(0);
  });

  it("flips a step to done with output on task-step-completed (success)", () => {
    let s = applyTaskEvent(
      freshState(),
      makeEvent(1, "task-plan", { plan: samplePlan, modelId: "m1" })
    );
    s = applyTaskEvent(
      s,
      makeEvent(2, "task-step-completed", {
        nodeId: "n1",
        output: { results: ["paper1", "paper2"] },
      })
    );
    expect(s.steps.n1.status).toBe("done");
    expect(s.steps.n1.output).toEqual({ results: ["paper1", "paper2"] });
    expect(s.steps.n1.completedAt).toBeGreaterThan(0);
  });

  it("flips a step to failed on task-step-completed with error", () => {
    let s = applyTaskEvent(
      freshState(),
      makeEvent(1, "task-plan", { plan: samplePlan, modelId: "m1" })
    );
    s = applyTaskEvent(
      s,
      makeEvent(2, "task-step-completed", {
        nodeId: "n1",
        error: "timeout",
        status: "failed",
      })
    );
    expect(s.steps.n1.status).toBe("failed");
    expect(s.steps.n1.error).toBe("timeout");
  });

  it("sets approvalGate when task-status awaiting_approval arrives", () => {
    const s = applyTaskEvent(
      freshState(),
      makeEvent(1, "task-status", {
        status: "awaiting_approval",
        gate: {
          nodeId: "g1",
          tier: "browser-use",
          rationale: "uses live browser",
          summary: "Open example.com",
        },
      })
    );
    expect(s.status).toBe("awaiting_approval");
    expect(s.approvalGate).toEqual({
      nodeId: "g1",
      tier: "browser-use",
      rationale: "uses live browser",
      summary: "Open example.com",
    });
  });

  it("clears approvalGate on subsequent running status", () => {
    let s = applyTaskEvent(
      freshState(),
      makeEvent(1, "task-status", {
        status: "awaiting_approval",
        gate: { nodeId: "g1", tier: "browser-use" },
      })
    );
    s = applyTaskEvent(
      s,
      makeEvent(2, "task-status", { status: "running" })
    );
    expect(s.approvalGate).toBeNull();
    expect(s.status).toBe("running");
  });

  it("sets finalResult and completed status on task-completed", () => {
    const s = applyTaskEvent(
      freshState(),
      makeEvent(1, "task-completed", { result: "All done." })
    );
    expect(s.status).toBe("completed");
    expect(s.finalResult).toBe("All done.");
    expect(s.completedAt).toBeGreaterThan(0);
  });

  it("sets error and failed status on task-failed (reason cost-cap)", () => {
    const s = applyTaskEvent(
      freshState(),
      makeEvent(1, "task-failed", {
        reason: "cost-cap",
        message: "Cap exceeded",
      })
    );
    expect(s.status).toBe("failed");
    expect(s.error).toBe("Cap exceeded");
  });

  it("maps cancelled reason to a cancelled status, not failed", () => {
    const s = applyTaskEvent(
      freshState(),
      makeEvent(1, "task-failed", { reason: "cancelled" })
    );
    expect(s.status).toBe("cancelled");
  });

  it("maps denied reason to cancelled with denial message", () => {
    const s = applyTaskEvent(
      freshState(),
      makeEvent(1, "task-failed", { reason: "denied" })
    );
    expect(s.status).toBe("cancelled");
    expect(s.error).toBe("denied");
  });

  it("ignores unknown event kinds without throwing", () => {
    const s = applyTaskEvent(
      freshState(),
      makeEvent(1, "made-up-kind", {})
    );
    expect(s.lastSeq).toBe(1);
    expect(s.status).toBe("pending");
  });
});
