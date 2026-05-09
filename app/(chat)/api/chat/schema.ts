import { z } from "zod";

const textPartSchema = z.object({
  type: z.enum(["text"]),
  text: z.string().min(1).max(2000),
});

const filePartSchema = z
  .object({
    type: z.enum(["file"]),
    mediaType: z.enum([
      "image/jpeg",
      "image/png",
      "text/csv",
      "application/csv",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/json",
    ]),
    filename: z.string().min(1).max(512).optional(),
    name: z.string().min(1).max(512).optional(),
    url: z.string().url(),
  })
  .refine((part) => part.filename || part.name, {
    message: "File name is required",
    path: ["filename"],
  });

const partSchema = z.union([textPartSchema, filePartSchema]);

const userMessageSchema = z.object({
  id: z.string().uuid(),
  role: z.enum(["user"]),
  parts: z.array(partSchema),
});

const toolApprovalMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  parts: z.array(z.record(z.unknown())),
});

/**
 * Optional hints from the client to nudge server-side model routing.
 * Never authoritative — the server picks the model. See
 * `selectChatModelForTurn` in `lib/ai/model-router.ts`.
 */
const routerHintsSchema = z
  .object({
    taskType: z.string().min(1).max(64).optional(),
    preferredQualities: z.array(z.string().min(1).max(48)).max(8).optional(),
  })
  .strict();

export const postRequestBodySchema = z.object({
  id: z.string().uuid(),
  message: userMessageSchema.optional(),
  messages: z.array(toolApprovalMessageSchema).optional(),
  selectedVisibilityType: z.enum(["public", "private"]),
  routerHints: routerHintsSchema.optional(),
});

export type PostRequestBody = z.infer<typeof postRequestBodySchema>;
