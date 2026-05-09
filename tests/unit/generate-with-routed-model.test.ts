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
  };
});

const ORIGINAL_FETCH = globalThis.fetch;

describe("generateWithRoutedModel — usage threading", () => {
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "sk-test";
    generateTextMock.mockReset();
    vi.resetModules();
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    delete process.env.ANTHROPIC_API_KEY;
  });

  it("returns text + usage on the gateway path", async () => {
    generateTextMock.mockResolvedValue({
      text: "hello world",
      usage: { inputTokens: 12, outputTokens: 34, totalTokens: 46 },
    });

    const { generateWithRoutedModel, MODEL_CATALOG } = await import(
      "@/lib/ai/model-router"
    );
    const gatewayModel = MODEL_CATALOG.find((m) => m.provider === "gateway");
    if (!gatewayModel) {
      throw new Error("expected at least one gateway model in catalog");
    }

    const result = await generateWithRoutedModel({
      model: gatewayModel,
      prompt: "test",
    });

    expect(result.text).toBe("hello world");
    expect(result.usage).toEqual({ promptTokens: 12, completionTokens: 34 });
  });

  it("returns text + usage on the Anthropic-direct path", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            content: [{ type: "text", text: "hi from claude" }],
            usage: { input_tokens: 7, output_tokens: 11 },
          }),
          { status: 200 }
        )
    ) as unknown as typeof globalThis.fetch;

    const { generateWithRoutedModel, MODEL_CATALOG } = await import(
      "@/lib/ai/model-router"
    );
    const anthropicModel = MODEL_CATALOG.find(
      (m) => m.provider === "anthropic"
    );
    if (!anthropicModel) {
      throw new Error("expected anthropic model in catalog");
    }

    const result = await generateWithRoutedModel({
      model: anthropicModel,
      prompt: "test",
    });

    expect(result.text).toBe("hi from claude");
    expect(result.usage).toEqual({ promptTokens: 7, completionTokens: 11 });
  });

  it("returns zero usage when gateway omits usage block", async () => {
    generateTextMock.mockResolvedValue({ text: "no usage here" });

    const { generateWithRoutedModel, MODEL_CATALOG } = await import(
      "@/lib/ai/model-router"
    );
    const gatewayModel = MODEL_CATALOG.find((m) => m.provider === "gateway");
    if (!gatewayModel) {
      throw new Error("expected gateway model in catalog");
    }

    const result = await generateWithRoutedModel({
      model: gatewayModel,
      prompt: "test",
    });

    expect(result.text).toBe("no usage here");
    expect(result.usage).toEqual({ promptTokens: 0, completionTokens: 0 });
  });
});
