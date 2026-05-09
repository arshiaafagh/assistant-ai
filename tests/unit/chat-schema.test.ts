import { describe, expect, it } from "vitest";
import { postRequestBodySchema } from "@/app/(chat)/api/chat/schema";

describe("postRequestBodySchema (P2 server-controlled routing)", () => {
  const baseMessage = {
    id: "11111111-1111-4111-8111-111111111111",
    role: "user" as const,
    parts: [{ type: "text" as const, text: "hi" }],
  };

  it("accepts a payload without selectedChatModel", () => {
    const parsed = postRequestBodySchema.safeParse({
      id: "00000000-0000-4000-8000-000000000001",
      message: baseMessage,
      selectedVisibilityType: "private",
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts an optional routerHints object", () => {
    const parsed = postRequestBodySchema.safeParse({
      id: "00000000-0000-4000-8000-000000000001",
      message: baseMessage,
      selectedVisibilityType: "private",
      routerHints: {
        taskType: "research",
        preferredQualities: ["agentic", "longContext"],
      },
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects routerHints with wrong shape", () => {
    const parsed = postRequestBodySchema.safeParse({
      id: "00000000-0000-4000-8000-000000000001",
      message: baseMessage,
      selectedVisibilityType: "private",
      routerHints: {
        preferredQualities: "not-an-array",
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("ignores any legacy selectedChatModel client may still send", () => {
    const parsed = postRequestBodySchema.safeParse({
      id: "00000000-0000-4000-8000-000000000001",
      message: baseMessage,
      selectedVisibilityType: "private",
      selectedChatModel: "moonshotai/kimi-k2.5",
    });
    // Schema should pass (extra keys are stripped, not rejected) and the
    // parsed shape must not contain selectedChatModel.
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect("selectedChatModel" in parsed.data).toBe(false);
    }
  });
});
