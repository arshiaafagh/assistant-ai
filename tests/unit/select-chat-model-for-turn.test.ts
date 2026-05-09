import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/types";

const ENV_KEYS = [
  "ALLOW_OPUS",
  "ANTHROPIC_API_KEY",
  "META_ROUTER_MODEL_ID",
  "MODEL_ROUTER_MODEL_ID",
] as const;

type EnvSnapshot = Partial<
  Record<(typeof ENV_KEYS)[number], string | undefined>
>;

function snapshot(): EnvSnapshot {
  const out: EnvSnapshot = {};
  for (const key of ENV_KEYS) {
    out[key] = process.env[key];
  }
  return out;
}

function restore(snap: EnvSnapshot) {
  for (const key of ENV_KEYS) {
    if (snap[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = snap[key];
    }
  }
}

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

function textMessage(text: string): ChatMessage {
  return {
    id: "u1",
    role: "user",
    parts: [{ type: "text", text }],
  } as ChatMessage;
}

function imageMessage(): ChatMessage {
  return {
    id: "u2",
    role: "user",
    parts: [
      {
        type: "file",
        mediaType: "image/png",
        url: "https://example.com/cat.png",
        filename: "cat.png",
      },
    ],
  } as ChatMessage;
}

describe("selectChatModelForTurn", () => {
  let snap: EnvSnapshot;

  beforeEach(() => {
    snap = snapshot();
    delete process.env.ALLOW_OPUS;
    process.env.ANTHROPIC_API_KEY = "sk-test";
    generateTextMock.mockReset();
    vi.resetModules();
  });

  afterEach(() => {
    restore(snap);
  });

  it("returns a vision-capable model when an image part is present", async () => {
    generateTextMock.mockResolvedValue({ text: "{}" });
    const { selectChatModelForTurn, MODEL_CATALOG } = await import(
      "@/lib/ai/model-router"
    );

    const visionIds = new Set(
      MODEL_CATALOG.filter((m) => m.capabilities.vision).map((m) => m.id)
    );
    const chosen = await selectChatModelForTurn({
      uiMessages: [imageMessage()],
    });

    expect(visionIds.has(chosen.id)).toBe(true);
    // Vision short-circuit should never call meta-router.
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("never returns Opus when ALLOW_OPUS is unset, even if meta-router asks", async () => {
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({ modelId: "claude-opus-4-7", reason: "x" }),
    });
    const { selectChatModelForTurn } = await import("@/lib/ai/model-router");

    const chosen = await selectChatModelForTurn({
      uiMessages: [textMessage("solve a hard math proof")],
    });

    expect(chosen.id).not.toBe("claude-opus-4-7");
  });

  it("can return Opus when ALLOW_OPUS=1 and meta-router selects it", async () => {
    process.env.ALLOW_OPUS = "1";
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({ modelId: "claude-opus-4-7", reason: "agentic" }),
    });
    const { selectChatModelForTurn } = await import("@/lib/ai/model-router");

    const chosen = await selectChatModelForTurn({
      uiMessages: [textMessage("write me a 50-step plan")],
    });

    expect(chosen.id).toBe("claude-opus-4-7");
  });

  it("falls back deterministically when meta-router throws", async () => {
    generateTextMock.mockRejectedValue(new Error("meta-router boom"));
    const { selectChatModelForTurn, MODEL_CATALOG } = await import(
      "@/lib/ai/model-router"
    );
    const allowedIds = new Set(MODEL_CATALOG.map((m) => m.id));

    const chosen = await selectChatModelForTurn({
      uiMessages: [textMessage("hi")],
    });

    expect(allowedIds.has(chosen.id)).toBe(true);
  });

  it("uses META_ROUTER_MODEL_ID env override for the meta-router language model", async () => {
    process.env.META_ROUTER_MODEL_ID = "google/gemini-2.5-flash";
    generateTextMock.mockResolvedValue({ text: "{}" });
    const providers = await import("@/lib/ai/providers");
    const getLanguageModelSpy = vi.spyOn(providers, "getLanguageModel");
    const { selectChatModelForTurn } = await import("@/lib/ai/model-router");

    await selectChatModelForTurn({ uiMessages: [textMessage("hello there")] });

    const calledIds = getLanguageModelSpy.mock.calls.map((c) => c[0]);
    expect(calledIds).toContain("google/gemini-2.5-flash");
  });
});
