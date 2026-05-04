/**
 * Phase 5 — sub-tool wrappers.
 *
 * The browser orchestrator agent can call into the existing OI catalog
 * tools (code-execution, research, summarize) mid-workflow without us
 * reimplementing them. Each wrapper:
 *
 *   1. Looks up the catalog tool by id at execute-time (lazy, so the
 *      module import graph stays acyclic with `lib/tools/registry`).
 *   2. Validates the agent-supplied `input` against the catalog tool's
 *      own Zod schema.
 *   3. Calls the catalog tool with the parent ToolContext, so progress
 *      events from the sub-tool stream into the same chat run.
 *   4. Records a `tool_call` RecordedAction so the sanitizer can persist
 *      the call as a `tool_call` WorkflowStep for Tier 2 replay.
 *
 * The agent never receives the catalog tool's full progress stream —
 * only the structured return value, optionally bound to a name for use
 * by later steps via `{{bindingName}}`.
 */

import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { Recorder } from "@/lib/browser-control/discovery/recorder";
import type { Guardrails } from "@/lib/browser-control/orchestration/guardrails";
import type { ToolContext } from "@/lib/tools/types";

// Lazy registry lookup — `lib/tools/registry` re-imports back into
// `lib/browser-control` via the web-automation catalog tool definition,
// so the registry must be loaded at execute-time, not module-load-time.
async function loadRegistryToolById(id: string) {
  const mod = await import("@/lib/tools/registry");
  return mod.getRegisteredToolById(id);
}

export type SubToolDeps = {
  ctx: ToolContext;
  recorder: Recorder;
  guardrails: Guardrails;
};

const SUB_TOOL_DESCRIPTIONS: Record<string, string> = {
  "code-execution":
    "Run a sandboxed Python script for calculation, data transformation, or file generation. Pass `input.task` as a directive describing what the script should do; optionally `input.outputFormat`. Use this for any math, percentage, conversion, or file-producing step the workflow needs.",
  research:
    "Run a multi-step research task. Pass `input.topic` as the question. Use this only when the workflow legitimately needs external information that isn't on the current page.",
  summarize:
    "Summarize a long piece of text. Pass `input.text` (the text to summarize) and optionally `input.style` ('bullets' or 'paragraph').",
};

export function buildSubToolWrapper(toolId: string, deps: SubToolDeps) {
  const description =
    SUB_TOOL_DESCRIPTIONS[toolId] ??
    `Call the OI ${toolId} tool with structured input.`;

  return createTool({
    id: toolId.replace(/-/g, "_"),
    description,
    inputSchema: z.object({
      input: z
        .record(z.string(), z.unknown())
        .describe(
          "Structured input for the catalog tool. Must match its native schema."
        ),
      bindingName: z
        .string()
        .optional()
        .describe(
          "If set, the tool's return value is bound to this name and can be referenced by later workflow steps via {{bindingName}}."
        ),
      reasoning: z
        .string()
        .describe(
          "One-sentence rationale for why this sub-tool call is needed. NEVER include sensitive values."
        ),
    }),
    execute: async (input) => {
      deps.guardrails.assertCanCallSubTool(toolId);
      deps.ctx.emit({ kind: "thinking", intent: input.reasoning });

      const tool = await loadRegistryToolById(toolId);
      if (!tool) {
        return { ok: false, reason: `sub-tool-not-found:${toolId}` };
      }

      let parsed: unknown;
      try {
        parsed = tool.inputSchema.parse(input.input);
      } catch (err) {
        const reason = err instanceof Error ? err.message : "invalid-input";
        return { ok: false, reason: `sub-tool-input-invalid: ${reason}` };
      }

      try {
        const result = await tool.execute(parsed as never, deps.ctx);

        deps.recorder.record({
          kind: "tool_call",
          toolId,
          input: parsed,
          output: result,
          bindingName: input.bindingName,
          timestamp: Date.now(),
        });

        deps.ctx.emit({
          kind: "browser-action",
          action: `Sub-tool ${toolId} completed`,
          result: "ok",
        });

        return {
          ok: true,
          result,
          bindingName: input.bindingName,
        };
      } catch (err) {
        const reason = err instanceof Error ? err.message : "sub-tool-failed";
        deps.ctx.emit({
          kind: "browser-action",
          action: `Sub-tool ${toolId} failed`,
          result: "failed",
        });
        return { ok: false, reason };
      }
    },
  });
}
