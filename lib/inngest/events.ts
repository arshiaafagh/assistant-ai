import { z } from "zod";

// ─── Event payload schemas ────────────────────────────────────────────────────

export const taskCreatedDataSchema = z.object({
  taskId: z.string().uuid(),
  userId: z.string().uuid(),
});

export const taskCancelDataSchema = z.object({
  taskId: z.string().uuid(),
});

export const taskResumeDataSchema = z.object({
  taskId: z.string().uuid(),
  approved: z.boolean(),
});

export const scheduleFireDataSchema = z.object({
  scheduleId: z.string().uuid(),
});

export const subagentDispatchDataSchema = z.object({
  taskId: z.string().uuid(),
  nodeId: z.string(),
});

// ─── Event name constants ─────────────────────────────────────────────────────

export const INNGEST_EVENTS = {
  TASK_CREATED: "task.created",
  TASK_CANCEL: "task.cancel",
  TASK_RESUME: "task.resume",
  SCHEDULE_FIRE: "schedule.fire",
  SUBAGENT_DISPATCH: "subagent.dispatch",
} as const;

// ─── Typed event definitions (for use with inngest.createFunction) ───────────

export type InngestEvents = {
  "task.created": { data: z.infer<typeof taskCreatedDataSchema> };
  "task.cancel": { data: z.infer<typeof taskCancelDataSchema> };
  "task.resume": { data: z.infer<typeof taskResumeDataSchema> };
  "schedule.fire": { data: z.infer<typeof scheduleFireDataSchema> };
  "subagent.dispatch": { data: z.infer<typeof subagentDispatchDataSchema> };
};
