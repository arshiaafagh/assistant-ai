import { type Tool as ModelTool, tool, type UIMessageStreamWriter } from "ai";
import type { Session } from "next-auth";
import {
  generateWithRoutedModel,
  type ModelCatalogEntry,
  selectModelForTask,
} from "@/lib/ai/model-router";
import type { ChatMessage } from "@/lib/types";
import { codeExecutionTool } from "./definitions/code-execution";
import { renderCanvasTool } from "./definitions/render-canvas";
import { researchTool } from "./definitions/research";
import { spreadsheetAnalysisTool } from "./definitions/spreadsheet-analysis";
import { summarizeTool } from "./definitions/summarize";
import { webAutomationTool } from "./definitions/web-automation";
import { withEmitter } from "./runtime";
import type {
  AnyTool,
  ToolContext,
  ToolInputFile,
  ToolProgressEvent,
  ToolProgressPayload,
} from "./types";

// === REGISTER ALL TOOLS HERE ============================================
// To add a new tool: create lib/tools/definitions/<your-tool>.ts (export a
// `Tool`), then add it to this array. That's it — it shows up in the
// model's tool catalog automatically and renders in the chat UI.
export const tools: AnyTool[] = [
  summarizeTool,
  researchTool,
  spreadsheetAnalysisTool,
  codeExecutionTool,
  renderCanvasTool,
  webAutomationTool,
];
// =========================================================================

export const toolsById = new Map(tools.map((t) => [t.id, t]));

/**
 * Look up a registered tool by id.
 * Used by the browser-control orchestrator's sub-tool wrappers (Phase 5+)
 * to call catalog tools (code-execution, research, summarize) from within
 * a workflow without duplicating their implementation.
 */
export function getRegisteredToolById(id: string): AnyTool | undefined {
  return toolsById.get(id);
}

export type ToolRegistryContext = {
  dataStream: UIMessageStreamWriter<ChatMessage>;
  recentFiles?: ToolInputFile[];
  session: Session;
  modelId: string;
  /**
   * Display label for the chat-turn model. Threaded so the registry can
   * announce the active model for tool-internal work via `data-model-used`,
   * and so the UI badge reflects what is actually generating tokens at any
   * given moment (chat model → tool's picked model → chat model).
   */
  chatModelLabel: string;
  /**
   * Optional cancellation signal forwarded to every tool's `ctx.signal`.
   * Inline mode (chat HTTP) does not currently surface user-side cancel;
   * durable mode (P3) builds a signal that fires on `task.cancel` or
   * cost-cap-exceeded.
   */
  signal?: AbortSignal;
};

// Convert each tool definition into a fully-wired AI SDK tool. The returned
// object is intended to be spread into `streamText({ tools: { ... } })`.
//
// Each tool:
//   * uses its id as the AI SDK tool name (so the model calls it directly).
//   * runs the tool inside an AsyncLocalStorage context so any nested code
//     (Mastra steps, helpers) can emit progress with `emitProgress(...)`.
//   * streams progress events to the UI as `data-tool-progress` parts,
//     keyed by the tool call id (which is also the tool run id).
//
// Pass `allowedToolIds` to restrict the returned set (used by
// `buildSubsetRegistryTools` for subagents).
export function buildRegistryTools(
  ctx: ToolRegistryContext & { allowedToolIds?: readonly string[] }
): Record<string, ModelTool> {
  const result: Record<string, ModelTool> = {};

  const allowedSet = ctx.allowedToolIds
    ? new Set(ctx.allowedToolIds)
    : null;

  for (const def of tools) {
    if (allowedSet && !allowedSet.has(def.id)) {
      continue;
    }
    const description = `${def.description}\n\nWhen to use: ${def.whenToUse}`;

    result[def.id] = tool({
      description,
      inputSchema: def.inputSchema,
      execute: async (input, { toolCallId }) => {
        const runId = toolCallId;

        // TEMP_TOOL_TRIGGER_LOG: remove or edit this when tool debugging is done.
        console.log("[TEMP_TOOL_TRIGGER_LOG]", {
          toolId: def.id,
          runId,
          input,
        });

        const emit = (event: ToolProgressEvent) => {
          const payload: ToolProgressPayload = {
            toolId: def.id,
            toolName: def.name,
            category: def.category,
            event,
            timestamp: Date.now(),
          };
          ctx.dataStream.write({
            type: "data-tool-progress",
            id: runId,
            data: payload,
            transient: false,
          });
        };

        // Emits the active-model badge so the UI can show which model is
        // doing the work *right now* — chat model, then a tool's picked
        // model while the tool runs, then back to the chat model when the
        // tool's `execute` returns and control resumes.
        const announceActiveModel = (model: {
          id: string;
          label: string;
        }) => {
          ctx.dataStream.write({
            type: "data-model-used",
            data: { modelId: model.id, label: model.label },
            transient: false,
          });
        };

        const pickAndAnnounceModel = async (
          task: Parameters<typeof selectModelForTask>[0]
        ): Promise<ModelCatalogEntry> => {
          const model = await selectModelForTask(task);
          announceActiveModel(model);
          return model;
        };

        // Inline-mode signal: never aborted unless caller plumbs in their
        // own AbortController via ctx.signal. The chat HTTP path doesn't
        // currently surface user-side cancellation; durable mode does.
        const inlineSignal = ctx.signal ?? new AbortController().signal;

        const toolCtx: ToolContext = {
          emit,
          generateTextWithModelRouter: async ({
            maxTokens,
            prompt,
            task,
            temperature,
          }) => {
            const model = await pickAndAnnounceModel({
              ...task,
              toolId: task.toolId ?? def.id,
            });
            const { text, usage } = await generateWithRoutedModel({
              maxTokens,
              model,
              prompt,
              temperature,
            });
            return { text, model, usage };
          },
          selectModelForTask: (task) =>
            pickAndAnnounceModel({
              ...task,
              toolId: task.toolId ?? def.id,
            }),
          step: async (meta, fn) => {
            const { step } = await import("./runtime");
            return step(meta, fn);
          },
          session: ctx.session,
          modelId: ctx.modelId,
          recentFiles: ctx.recentFiles ?? [],
          runId,
          dataStream: ctx.dataStream,
          signal: inlineSignal,
        };

        emit({ kind: "started", tier: def.tier });

        try {
          const executionResult = await withEmitter(emit, () =>
            def.execute(input, toolCtx)
          );
          emit({ kind: "completed" });
          return executionResult;
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          emit({ kind: "failed", error: message });
          throw error;
        } finally {
          // Restore the badge to the chat-turn model once the tool returns
          // (whether success or failure). The chat model is what resumes
          // synthesis after a tool call.
          announceActiveModel({
            id: ctx.modelId,
            label: ctx.chatModelLabel,
          });
        }
      },
    });
  }

  return result;
}

/**
 * Durable-mode subset of the registry. Builds a strict allowlist of
 * tools for a subagent invocation. Each call returns a fresh ToolSet
 * with `ctx.emit` routed through `publishTaskEvent` and `signal`
 * forwarded.
 *
 * Throws if any id in `toolIds` is not registered — the planner is
 * responsible for validating against the registry catalog before
 * producing the plan, so an unknown id here is a bug.
 */
export function buildSubsetRegistryTools(args: {
  taskId: string;
  nodeId: string;
  toolIds: readonly string[];
  session: Session;
  dataStream: UIMessageStreamWriter<ChatMessage>;
  recentFiles: ToolInputFile[];
  signal: AbortSignal;
}): Record<string, ModelTool> {
  for (const id of args.toolIds) {
    if (!toolsById.has(id)) {
      throw new Error(`buildSubsetRegistryTools: unknown tool id ${id}`);
    }
  }

  return buildRegistryTools({
    dataStream: args.dataStream,
    recentFiles: args.recentFiles,
    session: args.session,
    modelId: "",
    chatModelLabel: "",
    signal: args.signal,
    allowedToolIds: args.toolIds,
  });
}

// Compact catalog string for the system prompt. The model sees just enough
// to decide which tool to call; full input schemas come from the tool
// definitions themselves.
export function getToolCatalogPrompt(): string {
  if (tools.length === 0) {
    return "";
  }
  const lines = tools.map((t) => `- ${t.id} — ${t.description} ${t.whenToUse}`);
  return `Available tools (call by name as a tool):\n${lines.join("\n")}`;
}

export const toolIds = tools.map((t) => t.id);
