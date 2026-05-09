import "server-only";

import { generateText } from "ai";
import { z } from "zod";
import type { ChatMessage } from "@/lib/types";
import { DEFAULT_CHAT_MODEL } from "./models";
import { getLanguageModel } from "./providers";

export type ModelProvider = "anthropic" | "gateway";

/**
 * Capability tags used by the meta-router and deterministic fallback to
 * score candidate models. Booleans on purpose — keeps the prompt to the
 * meta-router compact and the fallback scoring trivial.
 */
export type ModelCapabilities = {
  /** Native function/tool calling. */
  tools: boolean;
  /** Image input. */
  vision: boolean;
  /** Dedicated reasoning mode (chain-of-thought as a first-class output). */
  reasoning: boolean;
  /** Comfortable above ~64k tokens of context. */
  longContext: boolean;
  /** Lowest-cost tier — fine for routing/classification/summarization. */
  cheap: boolean;
  /** Low time-to-first-token. */
  fast: boolean;
  /** Strong at multi-step tool-use loops, planning, agent workflows. */
  agentic: boolean;
};

export type ModelCatalogEntry = {
  id: string;
  label: string;
  provider: ModelProvider;
  costTier: "cheap" | "standard" | "premium";
  strengths: string[];
  tradeoffs: string[];
  capabilities: ModelCapabilities;
  env?: {
    apiKey?: string;
  };
};

export type ModelRoutingTask = {
  toolId: string;
  taskType: string;
  goal: string;
  preferredQualities: string[];
  constraints?: string[];
};

export type ChatRouterHints = {
  taskType?: string;
  preferredQualities?: string[];
};

const cap = (overrides: Partial<ModelCapabilities>): ModelCapabilities => ({
  tools: false,
  vision: false,
  reasoning: false,
  longContext: false,
  cheap: false,
  fast: false,
  agentic: false,
  ...overrides,
});

/**
 * Source-of-truth model roster for server-controlled routing.
 *
 * Each entry mirrors a model that is wired up in `lib/ai/models.ts` (chat UI)
 * and/or available through the AI Gateway. Capability flags drive both:
 *   - `selectChatModelForTurn`: chooses the model for a given chat turn.
 *   - `selectModelForTask`: tool-internal model selection.
 *
 * Adding a model is two changes: (1) append here, (2) ensure provider keys
 * are configured. Adding Opus is a flag flip — see `maybeIncludeOpus`.
 */
export const MODEL_CATALOG: ModelCatalogEntry[] = [
  {
    id: "moonshotai/kimi-k2.5",
    label: "Kimi K2.5",
    provider: "gateway",
    costTier: "standard",
    strengths: [
      "general chat",
      "tool-use loops",
      "synthesis",
      "long-context reading",
    ],
    tradeoffs: ["less specialized than Sonnet for deep code reasoning"],
    capabilities: cap({
      tools: true,
      longContext: true,
      agentic: true,
    }),
  },
  {
    id: "mistral/mistral-small",
    label: "Mistral Small",
    provider: "gateway",
    costTier: "cheap",
    strengths: ["routing", "classification", "fast vision", "short summaries"],
    tradeoffs: ["weak on complex code generation"],
    capabilities: cap({
      tools: true,
      vision: true,
      cheap: true,
      fast: true,
    }),
  },
  {
    id: "mistral/codestral",
    label: "Codestral",
    provider: "gateway",
    costTier: "standard",
    strengths: ["code generation", "debugging", "structured outputs"],
    tradeoffs: ["less specialized for ambiguous business analysis"],
    capabilities: cap({
      tools: true,
    }),
  },
  {
    id: "deepseek/deepseek-v3.2",
    label: "DeepSeek V3.2",
    provider: "gateway",
    costTier: "standard",
    strengths: ["general reasoning", "tool use", "code"],
    tradeoffs: ["less polished prose than Sonnet/Kimi"],
    capabilities: cap({
      tools: true,
      longContext: true,
    }),
  },
  {
    id: "openai/gpt-oss-20b",
    label: "GPT OSS 20B",
    provider: "gateway",
    costTier: "cheap",
    strengths: ["compact reasoning", "low-cost analysis"],
    tradeoffs: ["no native tool calling"],
    capabilities: cap({
      reasoning: true,
      cheap: true,
      fast: true,
    }),
  },
  {
    id: "openai/gpt-oss-120b",
    label: "GPT OSS 120B",
    provider: "gateway",
    costTier: "standard",
    strengths: ["open-source reasoning", "math", "stepwise analysis"],
    tradeoffs: ["no native tool calling", "slower than 20B sibling"],
    capabilities: cap({
      reasoning: true,
    }),
  },
  {
    id: "xai/grok-4.1-fast-non-reasoning",
    label: "Grok 4.1 Fast",
    provider: "gateway",
    costTier: "cheap",
    strengths: ["fast chat", "tool use", "short answers"],
    tradeoffs: ["non-reasoning variant"],
    capabilities: cap({
      tools: true,
      cheap: true,
      fast: true,
    }),
  },
  {
    id: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    provider: "anthropic",
    costTier: "premium",
    strengths: [
      "best-in-class code generation",
      "spreadsheet reasoning",
      "data analysis planning",
      "Python generation",
      "structured outputs",
      "agentic tool-use loops",
      "business analysis",
    ],
    tradeoffs: ["requires ANTHROPIC_API_KEY", "premium cost"],
    capabilities: cap({
      tools: true,
      vision: true,
      longContext: true,
      agentic: true,
    }),
    env: {
      apiKey: "ANTHROPIC_API_KEY",
    },
  },
];

export const OPUS_MODEL_ID = "claude-opus-4-7";

const OPUS_ENTRY: ModelCatalogEntry = {
  id: OPUS_MODEL_ID,
  label: "Claude Opus 4.7",
  provider: "anthropic",
  costTier: "premium",
  strengths: [
    "deepest multi-step reasoning",
    "ambiguous problem decomposition",
    "long-horizon agent planning",
    "complex code refactors with cross-file dependencies",
  ],
  tradeoffs: [
    "highest cost in the catalog",
    "slower TTFT than Sonnet",
    "overkill for routine chat",
  ],
  capabilities: cap({
    tools: true,
    vision: true,
    reasoning: true,
    longContext: true,
    agentic: true,
  }),
  env: {
    apiKey: "ANTHROPIC_API_KEY",
  },
};

/**
 * Returns the catalog with Opus appended iff `ALLOW_OPUS=1`. Read at call time
 * (not module load) so tests can flip the env var without re-importing.
 */
export function maybeIncludeOpus(
  catalog: ModelCatalogEntry[]
): ModelCatalogEntry[] {
  if (process.env.ALLOW_OPUS !== "1") {
    return catalog;
  }
  if (catalog.some((m) => m.id === OPUS_MODEL_ID)) {
    return catalog;
  }
  return [...catalog, OPUS_ENTRY];
}

/**
 * Meta-router model id. Defaults to Mistral Small but is overridable via env so
 * we can swap to e.g. Gemini 2.5 Flash without code changes.
 */
function getMetaRouterModelId(): string {
  return (
    process.env.META_ROUTER_MODEL_ID ??
    process.env.MODEL_ROUTER_MODEL_ID ??
    "mistral/mistral-small"
  );
}

/** Planning-heavy tool work: pin Sonnet when configured. */
const CLAUDE_SONNET_MODEL_ID = "claude-sonnet-4-6";

const TASK_TYPES_PREFER_SONNET = new Set([
  "python-script-planning",
  "spreadsheet-script-planning",
]);

const routeDecisionSchema = z.object({
  modelId: z.string().min(1),
  reason: z.string().min(1).max(300),
});

const anthropicMessageResponseSchema = z.object({
  content: z.array(
    z.object({
      type: z.string(),
      text: z.string().optional(),
    })
  ),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
    })
    .optional(),
});

const gatewayUsageSchema = z
  .object({
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    promptTokens: z.number().optional(),
    completionTokens: z.number().optional(),
  })
  .partial();

export type ModelUsage = {
  promptTokens: number;
  completionTokens: number;
};

export type RoutedGenerationResult = {
  text: string;
  usage: ModelUsage;
};

export async function selectModelForTask(
  task: ModelRoutingTask
): Promise<ModelCatalogEntry> {
  const catalog = maybeIncludeOpus(MODEL_CATALOG);
  const availableModels = catalog.filter(isModelConfigured);
  if (availableModels.length === 0) {
    throw new Error("No configured models are available for routing.");
  }

  const sonnet = availableModels.find(
    (model) => model.id === CLAUDE_SONNET_MODEL_ID
  );
  if (sonnet && TASK_TYPES_PREFER_SONNET.has(task.taskType)) {
    console.log("[MODEL_ROUTER] pinned model for task type", {
      taskType: task.taskType,
      toolId: task.toolId,
      model: sonnet.id,
    });
    return sonnet;
  }

  const fallback = chooseDeterministicFallback(task, availableModels);
  const metaRouterModelId = getMetaRouterModelId();

  console.log("[MODEL_ROUTER] selecting model", {
    metaRouter: metaRouterModelId,
    task,
    candidates: availableModels.map((model) => ({
      id: model.id,
      provider: model.provider,
      costTier: model.costTier,
    })),
    fallback: fallback.id,
  });

  try {
    const { text } = await generateText({
      model: getLanguageModel(metaRouterModelId),
      prompt: buildRoutingPrompt(task, availableModels),
      temperature: 0,
    });
    const decision = routeDecisionSchema.parse(
      JSON.parse(extractJsonObject(text))
    );
    const selected =
      availableModels.find((model) => model.id === decision.modelId) ??
      fallback;

    console.log("[MODEL_ROUTER] selected model", {
      selected: selected.id,
      provider: selected.provider,
      reason: decision.reason,
    });

    return selected;
  } catch (error) {
    console.warn("[MODEL_ROUTER] selector failed; using fallback", {
      fallback: fallback.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return fallback;
  }
}

/**
 * Picks the chat model for a single chat turn. The server is the only authority
 * here — the client no longer sends a model id.
 *
 * Order of operations:
 *   1. Vision short-circuit. If the user attached an image, return the
 *      cheapest vision-capable model (saves a meta-router call).
 *   2. Meta-router. Asks a tiny model (Mistral Small by default; swap with
 *      `META_ROUTER_MODEL_ID`) to pick from the allowlist.
 *   3. Strict allowlist + Opus gate. The result must be in the configured
 *      catalog and must not be Opus unless `ALLOW_OPUS=1`.
 *   4. Deterministic fallback on any failure.
 */
export async function selectChatModelForTurn({
  uiMessages,
  hints,
}: {
  uiMessages: ChatMessage[];
  hints?: ChatRouterHints;
}): Promise<ModelCatalogEntry> {
  const catalog = maybeIncludeOpus(MODEL_CATALOG);
  const availableModels = catalog.filter(isModelConfigured);
  if (availableModels.length === 0) {
    throw new Error("No configured models are available for routing.");
  }

  if (hasUserImage(uiMessages)) {
    const visionModel = pickCheapestVisionModel(availableModels);
    if (visionModel) {
      console.log("[MODEL_ROUTER] vision short-circuit", {
        model: visionModel.id,
      });
      return visionModel;
    }
  }

  const recentText = extractRecentUserText(uiMessages);
  const task: ModelRoutingTask = {
    toolId: "chat",
    taskType: hints?.taskType ?? "chat-turn",
    goal: recentText,
    preferredQualities: hints?.preferredQualities ?? [],
  };

  const fallback = chooseDeterministicFallback(task, availableModels);
  const metaRouterModelId = getMetaRouterModelId();

  console.log("[MODEL_ROUTER] selecting chat model", {
    metaRouter: metaRouterModelId,
    hints,
    candidates: availableModels.map((m) => m.id),
    fallback: fallback.id,
  });

  try {
    const { text } = await generateText({
      model: getLanguageModel(metaRouterModelId),
      prompt: buildRoutingPrompt(task, availableModels),
      temperature: 0,
    });
    const decision = routeDecisionSchema.parse(
      JSON.parse(extractJsonObject(text))
    );
    const selected =
      availableModels.find((model) => model.id === decision.modelId) ??
      fallback;

    console.log("[MODEL_ROUTER] selected chat model", {
      selected: selected.id,
      reason: decision.reason,
    });
    return selected;
  } catch (error) {
    console.warn("[MODEL_ROUTER] chat selector failed; using fallback", {
      fallback: fallback.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return fallback;
  }
}

export async function generateWithRoutedModel({
  maxTokens = 4096,
  model,
  prompt,
  temperature = 0,
}: {
  model: ModelCatalogEntry;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
}): Promise<RoutedGenerationResult> {
  console.log("[MODEL_ROUTER] generating with selected model", {
    model: model.id,
    provider: model.provider,
    maxTokens,
    temperature,
  });

  if (model.provider === "anthropic") {
    return generateWithAnthropic({ maxTokens, model, prompt, temperature });
  }

  const result = await generateText({
    maxOutputTokens: maxTokens,
    model: getLanguageModel(model.id),
    prompt,
    temperature,
  });

  return {
    text: result.text,
    usage: parseGatewayUsage(result.usage),
  };
}

function parseGatewayUsage(raw: unknown): ModelUsage {
  const parsed = gatewayUsageSchema.safeParse(raw);
  if (!parsed.success) {
    return { promptTokens: 0, completionTokens: 0 };
  }
  return {
    promptTokens: parsed.data.inputTokens ?? parsed.data.promptTokens ?? 0,
    completionTokens:
      parsed.data.outputTokens ?? parsed.data.completionTokens ?? 0,
  };
}

const VISION_MEDIA_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

function hasUserImage(messages: ChatMessage[]): boolean {
  return messages.some(
    (message) =>
      message.role === "user" &&
      message.parts.some((part) => {
        if (part.type !== "file") {
          return false;
        }
        const mediaType = (part as { mediaType?: string }).mediaType;
        return Boolean(mediaType && VISION_MEDIA_TYPES.has(mediaType));
      })
  );
}

function pickCheapestVisionModel(
  models: ModelCatalogEntry[]
): ModelCatalogEntry | null {
  const visionModels = models.filter((m) => m.capabilities.vision);
  if (visionModels.length === 0) {
    return null;
  }
  return [...visionModels].sort((a, b) => costRank(a) - costRank(b))[0];
}

function extractRecentUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "user") {
      continue;
    }
    const text = message.parts
      .filter((p) => p.type === "text")
      .map((p) => (p as { text?: string }).text ?? "")
      .join(" ")
      .trim();
    if (text) {
      return text.slice(0, 1000);
    }
  }
  return "";
}

function buildRoutingPrompt(
  task: ModelRoutingTask,
  models: ModelCatalogEntry[]
) {
  return `Choose the best model for this subtask. Prefer the cheapest model that is likely to succeed. Return only JSON.

Task:
${JSON.stringify(task, null, 2)}

Available models:
${models
  .map(
    (model) => `- ${model.id}
  label: ${model.label}
  provider: ${model.provider}
  costTier: ${model.costTier}
  capabilities: ${capabilityList(model.capabilities)}
  strengths: ${model.strengths.join(", ")}
  tradeoffs: ${model.tradeoffs.join(", ")}`
  )
  .join("\n")}

Return exactly:
{
  "modelId": "one available model id",
  "reason": "brief reason"
}`;
}

function capabilityList(caps: ModelCapabilities): string {
  return Object.entries(caps)
    .filter(([, v]) => v)
    .map(([k]) => k)
    .join(", ");
}

function chooseDeterministicFallback(
  task: ModelRoutingTask,
  models: ModelCatalogEntry[]
) {
  const taskText = [
    task.toolId,
    task.taskType,
    task.goal,
    ...task.preferredQualities,
    ...(task.constraints ?? []),
  ]
    .join(" ")
    .toLowerCase();

  const scored = models
    .map((model) => {
      const strengthScore = model.strengths.reduce(
        (total, strength) =>
          taskText.includes(strength.toLowerCase()) ? total + 2 : total,
        0
      );
      const capabilityScore = Object.entries(model.capabilities).reduce(
        (total, [name, present]) =>
          present && taskText.includes(name.toLowerCase()) ? total + 1 : total,
        0
      );
      return { model, score: strengthScore + capabilityScore };
    })
    .sort((a, b) => b.score - a.score || costRank(a.model) - costRank(b.model));

  const winner = scored[0]?.model ?? models[0];
  if (winner.id === DEFAULT_CHAT_MODEL) {
    return winner;
  }
  if (scored[0]?.score === 0) {
    return models.find((m) => m.id === DEFAULT_CHAT_MODEL) ?? winner;
  }
  return winner;
}

function costRank(model: ModelCatalogEntry) {
  switch (model.costTier) {
    case "cheap":
      return 0;
    case "standard":
      return 1;
    case "premium":
      return 2;
    default:
      return 3;
  }
}

function isModelConfigured(model: ModelCatalogEntry) {
  if (!model.env?.apiKey) {
    return true;
  }
  return Boolean(process.env[model.env.apiKey]);
}

async function generateWithAnthropic({
  maxTokens,
  model,
  prompt,
  temperature,
}: {
  model: ModelCatalogEntry;
  prompt: string;
  maxTokens: number;
  temperature: number;
}): Promise<RoutedGenerationResult> {
  const apiKeyName = model.env?.apiKey ?? "ANTHROPIC_API_KEY";
  const apiKey = process.env[apiKeyName];
  if (!apiKey) {
    throw new Error(`${apiKeyName} is required for model ${model.id}.`);
  }

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
      "x-api-key": apiKey,
    },
    body: JSON.stringify({
      model: model.id,
      max_tokens: maxTokens,
      temperature,
      messages: [
        {
          role: "user",
          content: prompt,
        },
      ],
    }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Anthropic request failed for ${model.id} (${response.status}): ${trim(
        detail,
        800
      )}`
    );
  }

  const parsed = anthropicMessageResponseSchema.parse(await response.json());
  const text = parsed.content
    .filter((part) => part.type === "text" && part.text)
    .map((part) => part.text)
    .join("\n")
    .trim();
  return {
    text,
    usage: {
      promptTokens: parsed.usage?.input_tokens ?? 0,
      completionTokens: parsed.usage?.output_tokens ?? 0,
    },
  };
}

export function extractJsonObject(text: string) {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    return trimmed;
  }

  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Model did not return a JSON object.");
  }
  return trimmed.slice(start, end + 1);
}

function trim(value: string, maxChars: number) {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, maxChars)}...[truncated]`;
}
