import "server-only";

import { generateText } from "ai";
import { z } from "zod";
import { getLanguageModel } from "./providers";

export type ModelProvider = "anthropic" | "gateway";

export type ModelCatalogEntry = {
  id: string;
  label: string;
  provider: ModelProvider;
  costTier: "cheap" | "standard" | "premium";
  strengths: string[];
  tradeoffs: string[];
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

export const MODEL_CATALOG: ModelCatalogEntry[] = [
  {
    id: "mistral/mistral-small",
    label: "Mistral Small",
    provider: "gateway",
    costTier: "cheap",
    strengths: ["routing", "classification", "short summaries"],
    tradeoffs: ["not ideal for complex code generation"],
  },
  {
    id: "mistral/codestral",
    label: "Codestral",
    provider: "gateway",
    costTier: "standard",
    strengths: ["code generation", "debugging", "structured outputs"],
    tradeoffs: ["less specialized for ambiguous business analysis"],
  },
  {
    id: "moonshotai/kimi-k2.5",
    label: "Kimi K2.5",
    provider: "gateway",
    costTier: "standard",
    strengths: ["general reasoning", "tool use", "synthesis"],
    tradeoffs: ["provider availability can vary by gateway endpoint"],
  },
  {
    id: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    provider: "anthropic",
    costTier: "premium",
    strengths: [
      "Best at spreadsheet reasoning",
      "best at data analysis planning",
      "Best at code generation",
      "debugging",
      "Python generation",
      "structured outputs",
      "agentic workflows",
      "business analysis",
    ],
    tradeoffs: ["requires ANTHROPIC_API_KEY", "higher cost than router model"],
    env: {
      apiKey: "ANTHROPIC_API_KEY",
    },
  },
];

const DEFAULT_ROUTER_MODEL_ID =
  process.env.MODEL_ROUTER_MODEL_ID ?? "mistral/mistral-small";

/** Planning-heavy tool work: use Sonnet when configured instead of the cost-biased router. */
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
});

export async function selectModelForTask(
  task: ModelRoutingTask
): Promise<ModelCatalogEntry> {
  const availableModels = MODEL_CATALOG.filter(isModelConfigured);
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

  console.log("[MODEL_ROUTER] selecting model", {
    routerModel: DEFAULT_ROUTER_MODEL_ID,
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
      model: getLanguageModel(DEFAULT_ROUTER_MODEL_ID),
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
}): Promise<string> {
  console.log("[MODEL_ROUTER] generating with selected model", {
    model: model.id,
    provider: model.provider,
    maxTokens,
    temperature,
  });

  if (model.provider === "anthropic") {
    return generateWithAnthropic({ maxTokens, model, prompt, temperature });
  }

  const { text } = await generateText({
    maxOutputTokens: maxTokens,
    model: getLanguageModel(model.id),
    prompt,
    temperature,
  });
  return text;
}

function buildRoutingPrompt(
  task: ModelRoutingTask,
  models: ModelCatalogEntry[]
) {
  return `Choose the best model for this tool subtask. Prefer the cheapest model that is likely to succeed. Return only JSON.

Task:
${JSON.stringify(task, null, 2)}

Available models:
${models
  .map(
    (model) => `- ${model.id}
  label: ${model.label}
  provider: ${model.provider}
  costTier: ${model.costTier}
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
      const score = model.strengths.reduce(
        (total, strength) =>
          taskText.includes(strength.toLowerCase()) ? total + 2 : total,
        0
      );
      return { model, score };
    })
    .sort((a, b) => b.score - a.score || costRank(a.model) - costRank(b.model));

  return scored[0]?.model ?? models[0];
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
}) {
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
  return parsed.content
    .filter((part) => part.type === "text" && part.text)
    .map((part) => part.text)
    .join("\n")
    .trim();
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
