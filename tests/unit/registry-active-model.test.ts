import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ai/providers", () => ({
  getLanguageModel: () => "fake-language-model",
  getTitleModel: () => "fake-title-model",
}));

const generateTextMock = vi.fn();
vi.mock("ai", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("ai");
  return {
    ...actual,
    generateText: (...args: unknown[]) => generateTextMock(...args),
    // The registry imports `tool()` from "ai" — passthrough the actual impl
    // but expose `execute` directly so we can call it without an AI SDK loop.
  };
});

vi.mock("./../../lib/tools/runtime", () => ({
  withEmitter: async (_emit: unknown, fn: () => Promise<unknown>) => fn(),
  step: async (_meta: unknown, fn: () => Promise<unknown>) => fn(),
}));

describe("registry: data-model-used emissions", () => {
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "sk-test";
    delete process.env.ALLOW_OPUS;
    generateTextMock.mockReset();
    vi.resetModules();
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
  });

  it("announces the chat model on tool completion (tool-internal model differs)", async () => {
    // Meta-router picks Mistral Small (cheap) for the tool-internal task.
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({
        modelId: "mistral/mistral-small",
        reason: "test",
      }),
      usage: { inputTokens: 5, outputTokens: 5 },
    });

    const { buildRegistryTools } = await import("@/lib/tools/registry");

    const writes: Array<{
      type: string;
      data: unknown;
    }> = [];
    const dataStream = {
      write: (event: { type: string; data: unknown }) => {
        writes.push({ type: event.type, data: event.data });
      },
    } as unknown as Parameters<typeof buildRegistryTools>[0]["dataStream"];

    const tools = buildRegistryTools({
      dataStream,
      recentFiles: [],
      session: {} as never,
      modelId: "moonshotai/kimi-k2.5",
      chatModelLabel: "Kimi K2.5",
    });

    const summarize = tools.summarize;
    if (!summarize?.execute) {
      throw new Error("summarize tool missing execute");
    }

    await summarize.execute(
      { text: "hello world to summarize", style: "bullets" },
      { toolCallId: "call-1" } as never
    );

    const modelEvents = writes.filter((w) => w.type === "data-model-used");
    expect(modelEvents.length).toBeGreaterThanOrEqual(2);

    // Last emission must be the chat model — control returned to chat after
    // the tool finished, so the badge should restore.
    const lastModel = modelEvents.at(-1)?.data as {
      modelId: string;
      label: string;
    };
    expect(lastModel.modelId).toBe("moonshotai/kimi-k2.5");
    expect(lastModel.label).toBe("Kimi K2.5");

    // At least one earlier emission must be the tool-picked model.
    const toolPick = modelEvents.find(
      (w) =>
        (w.data as { modelId: string }).modelId === "mistral/mistral-small"
    );
    expect(toolPick).toBeDefined();
  });
});
