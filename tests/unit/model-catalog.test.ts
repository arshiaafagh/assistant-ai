import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

async function loadCatalog() {
  vi.resetModules();
  const mod = await import("@/lib/ai/model-router");
  return mod;
}

describe("MODEL_CATALOG", () => {
  let snap: EnvSnapshot;

  beforeEach(() => {
    snap = snapshot();
    delete process.env.ALLOW_OPUS;
    process.env.ANTHROPIC_API_KEY = "sk-test";
  });

  afterEach(() => {
    restore(snap);
  });

  it("contains every chatModels id plus Sonnet", async () => {
    const { MODEL_CATALOG } = await loadCatalog();
    const { chatModels } = await import("@/lib/ai/models");

    const ids = new Set(MODEL_CATALOG.map((m) => m.id));
    for (const cm of chatModels) {
      expect(ids).toContain(cm.id);
    }
    expect(ids).toContain("claude-sonnet-4-6");
  });

  it("every entry exposes the seven capability tag booleans", async () => {
    const { MODEL_CATALOG } = await loadCatalog();
    const expectedKeys = [
      "tools",
      "vision",
      "reasoning",
      "longContext",
      "cheap",
      "fast",
      "agentic",
    ];
    for (const entry of MODEL_CATALOG) {
      expect(entry.capabilities).toBeDefined();
      for (const key of expectedKeys) {
        expect(
          typeof entry.capabilities[key as keyof typeof entry.capabilities]
        ).toBe("boolean");
      }
    }
  });

  it("OPUS_MODEL_ID is the canonical opus id", async () => {
    const { OPUS_MODEL_ID } = await loadCatalog();
    expect(OPUS_MODEL_ID).toBe("claude-opus-4-7");
  });

  it("MODEL_CATALOG never contains Opus by default", async () => {
    const { MODEL_CATALOG } = await loadCatalog();
    expect(MODEL_CATALOG.some((m) => m.id === "claude-opus-4-7")).toBe(false);
  });

  it("maybeIncludeOpus is a no-op without ALLOW_OPUS", async () => {
    const { MODEL_CATALOG, maybeIncludeOpus } = await loadCatalog();
    const result = maybeIncludeOpus(MODEL_CATALOG);
    expect(result.some((m) => m.id === "claude-opus-4-7")).toBe(false);
  });

  it("maybeIncludeOpus appends Opus entry when ALLOW_OPUS=1", async () => {
    process.env.ALLOW_OPUS = "1";
    const { MODEL_CATALOG, maybeIncludeOpus } = await loadCatalog();
    const result = maybeIncludeOpus(MODEL_CATALOG);
    const opus = result.find((m) => m.id === "claude-opus-4-7");
    expect(opus).toBeDefined();
    expect(opus?.provider).toBe("anthropic");
    expect(opus?.costTier).toBe("premium");
    expect(opus?.capabilities.reasoning).toBe(true);
    expect(opus?.capabilities.agentic).toBe(true);
  });
});
