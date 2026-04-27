import type { UIMessageStreamWriter } from "ai";
import type { Session } from "next-auth";
import type { z } from "zod";
import type {
  ModelCatalogEntry,
  ModelRoutingTask,
} from "@/lib/ai/model-router";
import type { ChatMessage } from "@/lib/types";

// Tier system from DESIGN_PHILOSOPHY.md.
// Hand-authored = deterministic TS/YAML. Cached = recorded trajectory replay.
// Browser-use = live LLM-driven automation (Tier 3).
export type ToolTier = "hand-authored" | "cached" | "browser-use";

// Categorical labels used for color-coding (per design system).
export type ToolCategory =
  | "research"
  | "analysis"
  | "automation"
  | "writing"
  | "data"
  | "ops"
  | "general";

// A single planned step in a tool's execution. Shown to the user up-front.
export type ToolPlanStep = {
  id: string;
  title: string;
};

// Status of an individual step at runtime.
export type ToolStepStatus = "pending" | "running" | "done" | "failed";

// Progress events streamed from the server during a tool run.
// These are written to the AI SDK UI message stream as `data-tool-progress`
// parts, identified by the run's id (which is the tool call id).
export type ToolProgressEvent =
  | { kind: "started"; tier: ToolTier; plan?: ToolPlanStep[] }
  | { kind: "plan"; steps: ToolPlanStep[] }
  | {
      kind: "step";
      id: string;
      title: string;
      status: ToolStepStatus;
      detail?: string;
      error?: string;
    }
  | { kind: "log"; level: "info" | "warn" | "error"; message: string }
  | { kind: "artifact"; mediaType: string; data: unknown }
  | { kind: "completed"; summary?: string }
  | { kind: "failed"; error: string };

// What gets emitted by the chat route as a UI data part.
export type ToolProgressPayload = {
  toolId: string;
  toolName: string;
  category: ToolCategory;
  event: ToolProgressEvent;
  timestamp: number;
};

export type ToolInputFile = {
  name: string;
  url: string;
  mediaType: string;
};

export type ToolModelRoutingTask = Omit<ModelRoutingTask, "toolId"> & {
  toolId?: string;
};

export type ToolRoutedTextRequest = {
  task: ToolModelRoutingTask;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
};

export type ToolRoutedTextResult = {
  text: string;
  model: ModelCatalogEntry;
};

// Context passed to a tool's execute function.
export type ToolContext = {
  // Emit a single progress event. Streams immediately to the UI.
  emit: (event: ToolProgressEvent) => void;
  // Helper that wraps a fn with start/done/failed step events.
  step: <T>(
    meta: { id: string; title: string; detail?: string },
    fn: () => Promise<T>
  ) => Promise<T>;
  // The chat session.
  session: Session;
  // Selected chat model id (so tools can route or reuse it).
  modelId: string;
  // Select a model for this tool's internal model work. Tool definitions
  // should use this instead of hardcoding provider/model ids.
  selectModelForTask: (
    task: ToolModelRoutingTask
  ) => Promise<ModelCatalogEntry>;
  // Route and run one text generation call for this tool.
  generateTextWithModelRouter: (
    request: ToolRoutedTextRequest
  ) => Promise<ToolRoutedTextResult>;
  // Recent user-uploaded files from the current conversation. Tools should
  // prefer these over asking the model to copy attachment URLs into input.
  recentFiles: ToolInputFile[];
  // The run identifier (== tool call id). Used to correlate progress events.
  runId: string;
  // The AI SDK data stream writer, exposed for tools that need to write
  // arbitrary UI parts (artifacts, etc.).
  dataStream: UIMessageStreamWriter<ChatMessage>;
};

// A tool definition. Self-contained, registered once in lib/tools/registry.ts.
export type Tool<TInput extends z.ZodTypeAny = z.ZodTypeAny> = {
  // Identifier. MUST match the AI SDK tool name (kebab-case with no slashes).
  // The model calls the tool by this name.
  id: string;
  // User-facing title shown in the chat UI. Sentence case.
  name: string;
  // One-line description for the model.
  description: string;
  // Guidance for the model on when to invoke this tool. Verb-first.
  whenToUse: string;
  // Categorical tag for color/visual treatment.
  category: ToolCategory;
  // Tier — affects rendering (Tier 3 opens browser panel, etc.).
  tier: ToolTier;
  // Zod schema for the input the model must produce.
  inputSchema: TInput;
  // Execution. Returns the result handed back to the model.
  execute: (input: z.infer<TInput>, ctx: ToolContext) => Promise<unknown>;
};

// Helper alias for the registry.
export type AnyTool = Tool<z.ZodTypeAny>;
