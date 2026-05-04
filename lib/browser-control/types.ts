import { z } from "zod";

export const StepTypeEnum = z.enum([
  "navigate",
  "click",
  "fill",
  "credential_fill",
  "select",
  "upload",
  "wait",
  "extract",
  "tool_call",
  "assert",
]);

export const SelectorSchema = z.object({
  primary: z.string(),
  fallbacks: z.array(z.string()).default([]),
  description: z.string().optional(),
});

export const WorkflowStepSchema = z.object({
  id: z.string(),
  type: StepTypeEnum,
  selector: SelectorSchema.optional(),
  url: z.string().optional(),
  value: z.string().nullable().optional(),
  options: z.record(z.string(), z.unknown()).optional(),
  credentialField: z
    .enum(["username", "password", "totp", "custom"])
    .optional(),
  customCredentialKey: z.string().optional(),
  extractSchema: z.unknown().optional(),
  outputBinding: z.string().optional(),
  toolId: z.string().optional(),
  toolInput: z.record(z.string(), z.unknown()).optional(),
  waitForSelector: z.string().optional(),
  waitMs: z.number().int().nonnegative().optional(),
  retries: z.number().int().nonnegative().default(0),
  description: z.string(),
});

export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;

export const VariableDefSchema = z.object({
  name: z.string(),
  type: z.enum(["text", "number", "date", "file", "fileArray", "credential"]),
  description: z.string(),
  required: z.boolean().default(true),
  credentialPlatform: z.string().optional(),
});

export type VariableDef = z.infer<typeof VariableDefSchema>;
