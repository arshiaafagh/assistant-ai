import "server-only";

import type { Session } from "next-auth";
import {
  generateWithRoutedModel,
  type ModelCatalogEntry,
  selectModelForTask,
} from "@/lib/ai/model-router";
import { publishTaskEvent } from "@/lib/streaming/channels";
import {
  type AnyTool,
  type ToolContext,
  type ToolInputFile,
  type ToolProgressEvent,
  type ToolProgressPayload,
} from "@/lib/tools/types";
import { getRegisteredToolById } from "@/lib/tools/registry";
import { withEmitter } from "@/lib/tools/runtime";
import type { PlanNode, TaskPlan, ToolNode } from "./plan-schema";
import { recordModelUsage } from "./usage-tracker";

export type DispatchContext = {
  taskId: string;
  /** Mirrors task.userId so the dispatcher can build a `Session`-shaped object. */
  userId: string;
  /** Recent files threaded by `runTask` from `task.plan.metadata.recentFiles`. */
  recentFiles: ToolInputFile[];
  /** AbortSignal that fires on `task.cancel` or cost-cap. */
  signal: AbortSignal;
};

/**
 * Resolve a tool node's input. Literal `toolInput` values pass through;
 * upstream node-output references (`{ "$ref": "node-id" }`) are replaced
 * with the corresponding output. Throws on unresolvable refs.
 */
export function resolveInput(
  node: ToolNode,
  upstreamOutputs: Map<string, unknown>
): Record<string, unknown> {
  return resolveValue(node.toolInput, upstreamOutputs) as Record<string, unknown>;
}

function resolveValue(
  value: unknown,
  upstreamOutputs: Map<string, unknown>
): unknown {
  if (Array.isArray(value)) {
    return value.map((v) => resolveValue(v, upstreamOutputs));
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.$ref === "string") {
      if (!upstreamOutputs.has(obj.$ref)) {
        throw new Error(`unresolved upstream ref: ${obj.$ref}`);
      }
      return upstreamOutputs.get(obj.$ref);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = resolveValue(v, upstreamOutputs);
    }
    return out;
  }
  return value;
}

/**
 * Build a `ToolContext` for durable execution. Differences from the
 * inline registry:
 *   - `emit` writes to `publishTaskEvent` (Redis stream + DB ledger).
 *   - `dataStream` is a no-op-shaped writer that intercepts
 *     `data-tool-progress` parts and routes them through `publishTaskEvent`.
 *   - `selectModelForTask`/`generateTextWithModelRouter` record usage
 *     atomically against this task + step.
 *   - `signal` is the task-level abort signal.
 */
export function buildDurableToolContext(args: {
  task: { id: string; userId: string };
  node: { id: string; toolId: string };
  recentFiles: ToolInputFile[];
  signal: AbortSignal;
  session: Session;
  toolMeta: { id: string; name: string; category: AnyTool["category"] };
}): ToolContext {
  const { task, node, recentFiles, signal, session, toolMeta } = args;
  const runId = `${task.id}:${node.id}`;

  const emit = (event: ToolProgressEvent): void => {
    const payload: ToolProgressPayload = {
      toolId: toolMeta.id,
      toolName: toolMeta.name,
      category: toolMeta.category,
      event,
      timestamp: Date.now(),
    };
    void publishTaskEvent(task.id, {
      kind: "task-step-started", // generic envelope; specific kinds set elsewhere
      payload: {
        nodeId: node.id,
        toolId: toolMeta.id,
        toolPayload: payload,
      },
    });
  };

  // No-op shim writer: intercepts `data-tool-progress` parts and routes
  // them through publishTaskEvent. Other writes are dropped (artifacts
  // should be migrated to ctx.emit per PLAN.md §3.6).
  const dataStream = {
    write: (part: { type: string; data?: unknown; id?: string }) => {
      if (part.type === "data-tool-progress") {
        void publishTaskEvent(task.id, {
          kind: "task-step-started",
          payload: { nodeId: node.id, toolId: toolMeta.id, part },
        });
      }
      // Other types are silently dropped in durable mode.
    },
    // The chat path's writer has additional methods (merge, etc.) which
    // tools should not call from durable mode. We type-cast at the call
    // site rather than implementing them all here.
  } as unknown as ToolContext["dataStream"];

  return {
    emit,
    generateTextWithModelRouter: async ({
      maxTokens,
      prompt,
      task: routingTask,
      temperature,
    }) => {
      const model = await selectModelForTask({
        ...routingTask,
        toolId: routingTask.toolId ?? toolMeta.id,
      });
      const { text, usage } = await generateWithRoutedModel({
        maxTokens,
        model,
        prompt,
        temperature,
      });
      await recordModelUsage({
        taskId: task.id,
        taskStepId: { taskId: task.id, nodeId: node.id },
        modelId: model.id,
        usage,
      });
      return { text, model, usage };
    },
    selectModelForTask: async (routingTask) => {
      const model = await selectModelForTask({
        ...routingTask,
        toolId: routingTask.toolId ?? toolMeta.id,
      });
      return model;
    },
    step: async (meta, fn) => {
      const { step } = await import("@/lib/tools/runtime");
      return step(meta, fn);
    },
    session,
    modelId: "", // chat model is meaningless in durable mode
    recentFiles,
    runId,
    dataStream,
    signal,
  };
}

/**
 * Dispatch a `tool`-kind plan node. Loads the registered tool, resolves
 * its input, builds a DurableToolContext, runs the tool, returns the
 * output. `runTask` wraps this in a `step.run` boundary for retry/replay.
 */
export async function dispatchTool(args: {
  taskId: string;
  node: ToolNode;
  plan: TaskPlan;
  upstreamOutputs: Map<string, unknown>;
  context: DispatchContext;
  session: Session;
}): Promise<unknown> {
  const tool = getRegisteredToolById(args.node.toolId);
  if (!tool) {
    throw new Error(`unknown toolId: ${args.node.toolId}`);
  }

  const resolved = resolveInput(args.node, args.upstreamOutputs);
  const parsed = tool.inputSchema.safeParse(resolved);
  if (!parsed.success) {
    throw new Error(
      `tool input failed validation for ${tool.id}: ${parsed.error.message}`
    );
  }

  const ctx = buildDurableToolContext({
    task: { id: args.context.taskId, userId: args.context.userId },
    node: { id: args.node.id, toolId: tool.id },
    recentFiles: args.context.recentFiles,
    signal: args.context.signal,
    session: args.session,
    toolMeta: { id: tool.id, name: tool.name, category: tool.category },
  });

  const emit = ctx.emit;
  emit({ kind: "started", tier: tool.tier });
  try {
    const output = await withEmitter(emit, () => tool.execute(parsed.data, ctx));
    emit({ kind: "completed" });
    return output;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emit({ kind: "failed", error: message });
    throw error;
  }
}

/**
 * Lookup table for upstream outputs accumulated during plan execution.
 * Keys are node ids; values are the node's terminal output (whatever the
 * tool returned, or whatever the subagent synthesized).
 */
export type UpstreamOutputs = Map<string, unknown>;

/**
 * Walk the plan to find which upstream nodes a given node consumes.
 * Used by subagents to seed their initial context.
 */
export function collectInputRefs(node: PlanNode): string[] {
  switch (node.kind) {
    case "subagent":
      return node.inputRefs;
    case "synthesize":
      return node.inputRefs;
    case "tool":
    case "approval-gate":
      return [];
  }
}

// Re-export the catalog entry type for convenience to runTask consumers.
export type { ModelCatalogEntry };
