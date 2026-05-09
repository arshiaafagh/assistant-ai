import "server-only";

import { generateText, stepCountIs, streamText } from "ai";
import type { Session } from "next-auth";
import {
  type ChatRouterHints,
  selectModelForTask,
} from "@/lib/ai/model-router";
import { getLanguageModel } from "@/lib/ai/providers";
import { buildSubagentSystemPrompt } from "@/lib/agents/subagent-roles";
import { recordModelUsage } from "@/lib/agents/usage-tracker";
import { publishTaskEvent } from "@/lib/streaming/channels";
import {
  buildSubsetRegistryTools,
  toolsById,
} from "@/lib/tools/registry";
import type { ToolInputFile } from "@/lib/tools/types";
import type {
  PlanNode,
  SubagentNode,
  SynthesizeNode,
  TaskPlan,
} from "@/lib/agents/plan-schema";
import { inngest } from "../client";

/**
 * Build the array of upstream summaries the subagent needs as context.
 * Skips ids not yet in `upstreamOutputs` (shouldn't happen — toGenerations
 * guarantees deps run first — but we defend anyway).
 */
function summarizeUpstream(
  refs: readonly string[],
  upstreamOutputs: Map<string, unknown>,
  plan: TaskPlan
): Array<{ nodeId: string; title: string; output: unknown }> {
  return refs.map((id) => {
    const node = plan.nodes.find((n) => n.id === id) as PlanNode | undefined;
    return {
      nodeId: id,
      title: node?.title ?? id,
      output: upstreamOutputs.has(id) ? upstreamOutputs.get(id) : null,
    };
  });
}

function pickRoutingHint(
  override: ChatRouterHints | undefined,
  defaultHint: ChatRouterHints
): ChatRouterHints {
  return {
    taskType: override?.taskType ?? defaultHint.taskType,
    preferredQualities:
      override?.preferredQualities && override.preferredQualities.length > 0
        ? override.preferredQualities
        : defaultHint.preferredQualities,
  };
}

/**
 * Run a subagent node inline (within the parent step.run boundary).
 * Each subagent gets its own ToolContext, fresh emitter, and constrained
 * tool catalog filtered by `node.allowedToolIds`.
 */
export async function runSubagentInline(args: {
  taskId: string;
  userId: string;
  node: SubagentNode;
  upstreamOutputs: Map<string, unknown>;
  recentFiles: ToolInputFile[];
  session: Session;
  signal: AbortSignal;
  plan: TaskPlan;
}): Promise<unknown> {
  const { taskId, node, upstreamOutputs, recentFiles, session, signal, plan } =
    args;

  // Allowlist sanity — fail fast, not silently degrade.
  for (const id of node.allowedToolIds) {
    if (!toolsById.has(id)) {
      throw new Error(`subagent ${node.id} allowed unknown tool: ${id}`);
    }
  }

  const upstream = summarizeUpstream(node.inputRefs, upstreamOutputs, plan);

  // Pick the model with the routing hint (prefer subagent's > role default).
  const role = node.role;
  const defaultHint =
    role === "researcher"
      ? { taskType: "research", preferredQualities: ["agentic", "longContext"] }
      : { taskType: "generic-subagent", preferredQualities: [] };
  const routingHint = pickRoutingHint(node.routingHint, defaultHint);

  const model = await selectModelForTask({
    toolId: "subagent",
    taskType: routingHint.taskType ?? "subagent",
    goal: node.instructions,
    preferredQualities: routingHint.preferredQualities ?? [],
  });

  await publishTaskEvent(taskId, {
    kind: "task-step-started",
    payload: {
      nodeId: node.id,
      kind: "subagent",
      role: node.role,
      modelId: model.id,
    },
  });

  const systemPrompt = buildSubagentSystemPrompt({
    role: node.role,
    instructions: node.instructions,
    goal: node.instructions, // node-level goal is the per-node instruction
    upstreamSummaries: upstream,
  });

  // Build a synthetic UI stream writer that drops everything (durable
  // mode publishes via publishTaskEvent inside the wrapped tool ctx).
  const noopWriter = {
    write: () => undefined,
  } as unknown as Parameters<typeof buildSubsetRegistryTools>[0]["dataStream"];

  const tools = buildSubsetRegistryTools({
    taskId,
    nodeId: node.id,
    toolIds: node.allowedToolIds,
    session,
    dataStream: noopWriter,
    recentFiles,
    signal,
  });

  let aggregatedText = "";
  const result = await streamText({
    model: getLanguageModel(model.id),
    system: systemPrompt,
    prompt: node.instructions,
    tools,
    stopWhen: stepCountIs(node.maxToolCalls),
    abortSignal: signal,
    onStepFinish: async (event) => {
      aggregatedText += event.text ?? "";
      await publishTaskEvent(taskId, {
        kind: "task-step-started", // mid-step checkpoint
        payload: {
          nodeId: node.id,
          chunk: { text: event.text, finishReason: event.finishReason },
        },
      });
      if (event.usage) {
        await recordModelUsage({
          taskId,
          taskStepId: { taskId, nodeId: node.id },
          modelId: model.id,
          usage: {
            promptTokens:
              (event.usage as { inputTokens?: number; promptTokens?: number })
                .inputTokens ??
              (event.usage as { promptTokens?: number }).promptTokens ??
              0,
            completionTokens:
              (event.usage as { outputTokens?: number; completionTokens?: number })
                .outputTokens ??
              (event.usage as { completionTokens?: number }).completionTokens ??
              0,
          },
        });
      }
    },
  });

  // Drain the stream so the promise resolves.
  for await (const _ of result.textStream) {
    // consumed; aggregatedText collected via onStepFinish above
  }

  const finalText = aggregatedText.length > 0 ? aggregatedText : await result.text;
  return { text: finalText, modelId: model.id };
}

/**
 * Run a terminal `synthesize` node. Same shape as a subagent but no
 * tools — pure LLM combine over upstream outputs.
 */
export async function runSynthesizerInline(args: {
  taskId: string;
  node: SynthesizeNode;
  upstreamOutputs: Map<string, unknown>;
  plan: TaskPlan;
  signal: AbortSignal;
}): Promise<unknown> {
  const { taskId, node, upstreamOutputs, plan, signal } = args;
  const upstream = summarizeUpstream(node.inputRefs, upstreamOutputs, plan);

  const routingHint = pickRoutingHint(node.routingHint, {
    taskType: "synthesis",
    preferredQualities: ["reasoning", "longContext"],
  });

  const model = await selectModelForTask({
    toolId: "synthesizer",
    taskType: routingHint.taskType ?? "synthesis",
    goal: node.instructions,
    preferredQualities: routingHint.preferredQualities ?? [],
  });

  await publishTaskEvent(taskId, {
    kind: "task-step-started",
    payload: { nodeId: node.id, kind: "synthesize", modelId: model.id },
  });

  const system = buildSubagentSystemPrompt({
    role: "synthesizer",
    instructions: node.instructions,
    goal: node.instructions,
    upstreamSummaries: upstream,
  });

  const result = await generateText({
    model: getLanguageModel(model.id),
    system,
    prompt: "Produce the final answer per the instructions and upstream context.",
    abortSignal: signal,
  });

  if (result.usage) {
    await recordModelUsage({
      taskId,
      taskStepId: { taskId, nodeId: node.id },
      modelId: model.id,
      usage: {
        promptTokens:
          (result.usage as { inputTokens?: number; promptTokens?: number })
            .inputTokens ??
          (result.usage as { promptTokens?: number }).promptTokens ??
          0,
        completionTokens:
          (result.usage as { outputTokens?: number; completionTokens?: number })
            .outputTokens ??
          (result.usage as { completionTokens?: number }).completionTokens ??
          0,
      },
    });
  }

  return { text: result.text, modelId: model.id };
}

/**
 * Inngest function for the subagent.dispatch event. Reserved for future
 * use — runTask currently dispatches subagents inline within its own
 * step.run boundaries. When subagent fan-out grows beyond ~5 parallel
 * calls per task, switch to step.invoke here for finer-grained retry
 * isolation.
 */
export const dispatchSubagent = inngest.createFunction(
  {
    id: "dispatch-subagent",
    retries: 1,
    triggers: [{ event: "subagent.dispatch" }],
  },
  () => ({ ok: true, note: "subagents currently dispatched inline" })
);
