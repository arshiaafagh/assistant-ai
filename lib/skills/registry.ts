import { type Tool, tool, type UIMessageStreamWriter } from "ai";
import type { Session } from "next-auth";
import type { ChatMessage } from "@/lib/types";
import { withEmitter } from "./runtime";
import { codeExecutionSkill } from "./skills/code-execution";
import { researchSkill } from "./skills/research";
import { summarizeSkill } from "./skills/summarize";
import type {
  AnySkill,
  SkillContext,
  SkillProgressEvent,
  SkillProgressPayload,
} from "./types";

// === REGISTER ALL SKILLS HERE ============================================
// To add a new skill: create lib/skills/skills/<your-skill>.ts (export a
// `Skill`), then add it to this array. That's it — it shows up in the
// model's tool catalog automatically and renders in the chat UI.
export const skills: AnySkill[] = [
  summarizeSkill,
  researchSkill,
  codeExecutionSkill,
];
// =========================================================================

export const skillsById = new Map(skills.map((s) => [s.id, s]));

export type SkillRegistryContext = {
  dataStream: UIMessageStreamWriter<ChatMessage>;
  session: Session;
  modelId: string;
};

// Convert each skill into a fully-wired AI SDK tool. The returned object
// is intended to be spread into `streamText({ tools: { ... } })`.
//
// Each tool:
//   * uses its skill id as the AI SDK tool name (so the model calls it directly).
//   * runs the skill inside an AsyncLocalStorage context so any nested code
//     (Mastra steps, helpers) can emit progress with `emitProgress(...)`.
//   * streams progress events to the UI as `data-skill-progress` parts,
//     keyed by the tool call id (which is also the skill run id).
export function buildSkillTools(
  ctx: SkillRegistryContext
): Record<string, Tool> {
  const result: Record<string, Tool> = {};

  for (const skill of skills) {
    const description = `${skill.description}\n\nWhen to use: ${skill.whenToUse}`;

    result[skill.id] = tool({
      description,
      inputSchema: skill.inputSchema,
      execute: async (input, { toolCallId }) => {
        const runId = toolCallId;

        // TEMP_SKILL_TRIGGER_LOG: remove or edit this when skill debugging is done.
        console.log("[TEMP_SKILL_TRIGGER_LOG]", {
          skillId: skill.id,
          runId,
          input,
        });

        const emit = (event: SkillProgressEvent) => {
          const payload: SkillProgressPayload = {
            skillId: skill.id,
            skillName: skill.name,
            category: skill.category,
            event,
            timestamp: Date.now(),
          };
          ctx.dataStream.write({
            type: "data-skill-progress",
            id: runId,
            data: payload,
            transient: false,
          });
        };

        const skillCtx: SkillContext = {
          emit,
          step: async (meta, fn) => {
            const { step } = await import("./runtime");
            return step(meta, fn);
          },
          session: ctx.session,
          modelId: ctx.modelId,
          runId,
          dataStream: ctx.dataStream,
        };

        emit({ kind: "started", tier: skill.tier });

        try {
          const result = await withEmitter(emit, () =>
            skill.execute(input, skillCtx)
          );
          emit({ kind: "completed" });
          return result;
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
// to decide which skill to call; full input schemas come from the tool
// definitions themselves.
export function getSkillsCatalogPrompt(): string {
  if (skills.length === 0) {
    return "";
  }
  const lines = skills.map(
    (s) => `- ${s.id} — ${s.description} ${s.whenToUse}`
  );
  return `Available skills (call by name as a tool):\n${lines.join("\n")}`;
}

export const skillIds = skills.map((s) => s.id);
