import { type Tool as ModelTool, tool, type UIMessageStreamWriter } from "ai";
import type { Session } from "next-auth";
import {
  generateWithRoutedModel,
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
export function buildRegistryTools(
  ctx: ToolRegistryContext
): Record<string, ModelTool> {
  const result: Record<string, ModelTool> = {};

  for (const def of tools) {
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

        const toolCtx: ToolContext = {
          emit,
          generateTextWithModelRouter: async ({
            maxTokens,
            prompt,
            task,
            temperature,
          }) => {
            const model = await selectModelForTask({
              ...task,
              toolId: task.toolId ?? def.id,
            });
            const text = await generateWithRoutedModel({
              maxTokens,
              model,
              prompt,
              temperature,
            });
            return { text, model };
          },
          selectModelForTask: (task) =>
            selectModelForTask({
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
        }
      },
    });
  }

  return result;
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
