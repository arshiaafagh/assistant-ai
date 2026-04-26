import type { UIMessageStreamWriter } from "ai";
import type { Session } from "next-auth";
import type { z } from "zod";
import type { ChatMessage } from "@/lib/types";

// Tier system from DESIGN_PHILOSOPHY.md.
// Hand-authored = deterministic TS/YAML. Cached = recorded trajectory replay.
// Browser-use = live LLM-driven automation (Tier 3).
export type SkillTier = "hand-authored" | "cached" | "browser-use";

// Categorical labels used for color-coding (per design system).
export type SkillCategory =
  | "research"
  | "analysis"
  | "automation"
  | "writing"
  | "data"
  | "ops"
  | "general";

// A single planned step in a skill's execution. Shown to the user up-front.
export type SkillPlanStep = {
  id: string;
  title: string;
};

// Status of an individual step at runtime.
export type SkillStepStatus = "pending" | "running" | "done" | "failed";

// Progress events streamed from the server during a skill run.
// These are written to the AI SDK UI message stream as `data-skill-progress`
// parts, identified by the run's id (which is the tool call id).
export type SkillProgressEvent =
  | { kind: "started"; tier: SkillTier; plan?: SkillPlanStep[] }
  | { kind: "plan"; steps: SkillPlanStep[] }
  | {
      kind: "step";
      id: string;
      title: string;
      status: SkillStepStatus;
      detail?: string;
      error?: string;
    }
  | { kind: "log"; level: "info" | "warn" | "error"; message: string }
  | { kind: "artifact"; mediaType: string; data: unknown }
  | { kind: "completed"; summary?: string }
  | { kind: "failed"; error: string };

// What gets emitted by the chat route as a UI data part.
export type SkillProgressPayload = {
  skillId: string;
  skillName: string;
  category: SkillCategory;
  event: SkillProgressEvent;
  timestamp: number;
};

// Context passed to a skill's execute function.
export type SkillContext = {
  // Emit a single progress event. Streams immediately to the UI.
  emit: (event: SkillProgressEvent) => void;
  // Helper that wraps a fn with start/done/failed step events.
  step: <T>(
    meta: { id: string; title: string; detail?: string },
    fn: () => Promise<T>
  ) => Promise<T>;
  // The chat session.
  session: Session;
  // Selected chat model id (so skills can route or reuse it).
  modelId: string;
  // The run identifier (== tool call id). Used to correlate progress events.
  runId: string;
  // The AI SDK data stream writer, exposed for skills that need to write
  // arbitrary UI parts (artifacts, etc.).
  dataStream: UIMessageStreamWriter<ChatMessage>;
};

// A skill definition. Self-contained, registered once in lib/skills/registry.ts.
export type Skill<TInput extends z.ZodTypeAny = z.ZodTypeAny> = {
  // Identifier. MUST match the AI SDK tool name (kebab-case with no slashes).
  // The model calls the skill by this name.
  id: string;
  // User-facing title shown in the chat UI. Sentence case.
  name: string;
  // One-line description for the model.
  description: string;
  // Guidance for the model on when to invoke this skill. Verb-first.
  whenToUse: string;
  // Categorical tag for color/visual treatment.
  category: SkillCategory;
  // Tier — affects rendering (Tier 3 opens browser panel, etc.).
  tier: SkillTier;
  // Zod schema for the input the model must produce.
  inputSchema: TInput;
  // Execution. Returns the result handed back to the model.
  execute: (input: z.infer<TInput>, ctx: SkillContext) => Promise<unknown>;
};

// Helper alias for the registry.
export type AnySkill = Skill<z.ZodTypeAny>;
