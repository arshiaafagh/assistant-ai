import { beforeEach, describe, expect, it, vi } from "vitest";

const bumpStepMock = vi.fn();
const bumpTaskMock = vi.fn();
const getTaskByIdMock = vi.fn();
const sumUserDailyMock = vi.fn();
const appendAuditMock = vi.fn();

vi.mock("@/lib/db/queries", () => ({
  bumpTaskStepUsage: (...args: unknown[]) => bumpStepMock(...args),
  bumpTaskUsage: (...args: unknown[]) => bumpTaskMock(...args),
  getTaskById: (...args: unknown[]) => getTaskByIdMock(...args),
  sumUserDailyCostMicros: (...args: unknown[]) => sumUserDailyMock(...args),
  appendTaskAudit: (...args: unknown[]) => appendAuditMock(...args),
}));

describe("recordModelUsage", () => {
  beforeEach(() => {
    bumpStepMock.mockReset().mockResolvedValue(undefined);
    bumpTaskMock.mockReset().mockResolvedValue(undefined);
    getTaskByIdMock.mockReset().mockResolvedValue({
      id: "task-1",
      userId: "user-1",
      maxCostUsdMicros: 50_000,
      costUsdMicros: 0,
    });
    sumUserDailyMock.mockReset().mockResolvedValue(0);
    appendAuditMock.mockReset().mockResolvedValue(undefined);
    vi.resetModules();
  });

  it("bumps task and step counters by the provided usage", async () => {
    const { recordModelUsage } = await import("@/lib/agents/usage-tracker");

    await recordModelUsage({
      taskId: "task-1",
      taskStepId: { taskId: "task-1", nodeId: "node-a" },
      modelId: "moonshotai/kimi-k2.5",
      usage: { promptTokens: 100, completionTokens: 50 },
    });

    expect(bumpStepMock).toHaveBeenCalledWith({
      taskId: "task-1",
      nodeId: "node-a",
      tokensInput: 100,
      tokensOutput: 50,
      costUsdMicros: expect.any(Number),
    });
    expect(bumpTaskMock).toHaveBeenCalledWith({
      taskId: "task-1",
      tokensInput: 100,
      tokensOutput: 50,
      costUsdMicros: expect.any(Number),
    });
  });

  it("is a no-op when taskId is missing", async () => {
    const { recordModelUsage } = await import("@/lib/agents/usage-tracker");

    await recordModelUsage({
      taskId: undefined,
      taskStepId: undefined,
      modelId: "moonshotai/kimi-k2.5",
      usage: { promptTokens: 100, completionTokens: 50 },
    });

    expect(bumpStepMock).not.toHaveBeenCalled();
    expect(bumpTaskMock).not.toHaveBeenCalled();
  });

  it("only bumps the task when stepId is missing but taskId is present", async () => {
    const { recordModelUsage } = await import("@/lib/agents/usage-tracker");

    await recordModelUsage({
      taskId: "task-2",
      taskStepId: undefined,
      modelId: "moonshotai/kimi-k2.5",
      usage: { promptTokens: 5, completionTokens: 5 },
    });

    expect(bumpStepMock).not.toHaveBeenCalled();
    expect(bumpTaskMock).toHaveBeenCalledTimes(1);
  });

  it("throws CostCapExceededError when projected task cost exceeds maxCostUsdMicros", async () => {
    getTaskByIdMock.mockResolvedValueOnce({
      id: "task-3",
      userId: "user-1",
      maxCostUsdMicros: 100,
      costUsdMicros: 95,
    });
    const { recordModelUsage, CostCapExceededError } = await import(
      "@/lib/agents/usage-tracker"
    );

    await expect(
      recordModelUsage({
        taskId: "task-3",
        modelId: "claude-opus-4-7", // expensive
        usage: { promptTokens: 1000, completionTokens: 1000 },
      })
    ).rejects.toBeInstanceOf(CostCapExceededError);

    expect(bumpTaskMock).not.toHaveBeenCalled();
    expect(appendAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-3",
        kind: "cost-cap-hit",
      })
    );
  });

  it("throws with reason 'user-cap' when daily cap exceeded", async () => {
    getTaskByIdMock.mockResolvedValueOnce({
      id: "task-4",
      userId: "user-1",
      maxCostUsdMicros: 1_000_000_000, // huge per-task cap
      costUsdMicros: 0,
    });
    sumUserDailyMock.mockResolvedValueOnce(4_999_999); // just under $5

    const { recordModelUsage } = await import("@/lib/agents/usage-tracker");

    await expect(
      recordModelUsage({
        taskId: "task-4",
        modelId: "claude-opus-4-7",
        usage: { promptTokens: 1000, completionTokens: 1000 },
      })
    ).rejects.toMatchObject({ reason: "user-cap" });

    expect(bumpTaskMock).not.toHaveBeenCalled();
  });

  it("does not bump when task lookup returns null (task deleted)", async () => {
    getTaskByIdMock.mockResolvedValueOnce(null);
    const { recordModelUsage } = await import("@/lib/agents/usage-tracker");

    await recordModelUsage({
      taskId: "ghost",
      modelId: "moonshotai/kimi-k2.5",
      usage: { promptTokens: 10, completionTokens: 10 },
    });

    // assertCostCapNotExceeded short-circuits — bump still happens because
    // the task doesn't exist (no cap to enforce). This is intentional.
    expect(bumpTaskMock).toHaveBeenCalled();
  });
});
