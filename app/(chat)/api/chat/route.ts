import { geolocation, ipAddress } from "@vercel/functions";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  generateId,
  stepCountIs,
  streamText,
} from "ai";
import { checkBotId } from "botid/server";
import { after } from "next/server";
import { createResumableStreamContext } from "resumable-stream";
import { auth, type UserType } from "@/app/(auth)/auth";
import { entitlementsByUserType } from "@/lib/ai/entitlements";
import {
  allowedModelIds,
  chatModels,
  DEFAULT_CHAT_MODEL,
  getCapabilities,
  type ModelCapabilities,
} from "@/lib/ai/models";
import { type RequestHints, systemPrompt } from "@/lib/ai/prompts";
import { getLanguageModel } from "@/lib/ai/providers";
import { createDocument } from "@/lib/ai/tools/create-document";
import { editDocument } from "@/lib/ai/tools/edit-document";
import { getWeather } from "@/lib/ai/tools/get-weather";
import { requestSuggestions } from "@/lib/ai/tools/request-suggestions";
import { updateDocument } from "@/lib/ai/tools/update-document";
import { isProductionEnvironment } from "@/lib/constants";
import {
  createStreamId,
  deleteChatById,
  getChatById,
  getMessageCountByUserId,
  getMessagesByChatId,
  saveChat,
  saveMessages,
  updateChatTitleById,
  updateMessage,
} from "@/lib/db/queries";
import type { DBMessage } from "@/lib/db/schema";
import { ChatbotError } from "@/lib/errors";
import { checkIpRateLimit } from "@/lib/ratelimit";
import { buildRegistryTools, toolIds } from "@/lib/tools/registry";
import type { ToolInputFile } from "@/lib/tools/types";
import type { ChatMessage } from "@/lib/types";
import { convertToUIMessages, generateUUID } from "@/lib/utils";
import { generateTitleFromUserMessage } from "../../actions";
import { type PostRequestBody, postRequestBodySchema } from "./schema";

// Multi-agent tools (Mastra workflows) can take longer than a single
// model call. 300s requires Vercel Pro Fluid Compute; reduce on Hobby.
export const maxDuration = 300;

function getStreamContext() {
  try {
    return createResumableStreamContext({ waitUntil: after });
  } catch (_) {
    return null;
  }
}

export { getStreamContext };

function getRecentUserFiles(messages: ChatMessage[]): ToolInputFile[] {
  return messages
    .filter((message) => message.role === "user")
    .flatMap((message) =>
      message.parts.flatMap((part) => {
        if (part.type !== "file") {
          return [];
        }

        const filePart = part as typeof part & {
          filename?: string;
          name?: string;
          mediaType?: string;
          url?: string;
        };
        if (!filePart.url || !filePart.mediaType) {
          return [];
        }

        return [
          {
            name: filePart.filename ?? filePart.name ?? "uploaded-file",
            url: filePart.url,
            mediaType: filePart.mediaType,
          },
        ];
      })
    )
    .slice(-5);
}

// Language model providers (Vercel AI Gateway, OpenAI, Anthropic, etc.)
// only accept a narrow set of file media types directly. Anything else
// (CSV, XLSX, JSON, etc.) must be referenced as text and routed to a
// catalog tool such as `spreadsheet-analysis` instead, otherwise the
// gateway throws AI_UnsupportedFunctionalityError.
const MODEL_SUPPORTED_FILE_MEDIA_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

const PREFERRED_VISION_MODEL_IDS = ["mistral/mistral-small"];

function hasModelSupportedImage(messages: ChatMessage[]) {
  return messages.some(
    (message) =>
      message.role === "user" &&
      message.parts.some((part) => {
        if (part.type !== "file") {
          return false;
        }

        const mediaType = (part as typeof part & { mediaType?: string })
          .mediaType;
        return Boolean(
          mediaType && MODEL_SUPPORTED_FILE_MEDIA_TYPES.has(mediaType)
        );
      })
  );
}

function selectChatModelForMessages({
  modelCapabilities,
  requestedModelId,
  uiMessages,
}: {
  modelCapabilities: Record<string, ModelCapabilities>;
  requestedModelId: string;
  uiMessages: ChatMessage[];
}) {
  if (
    !hasModelSupportedImage(uiMessages) ||
    modelCapabilities[requestedModelId]?.vision
  ) {
    return requestedModelId;
  }

  const visionModelId =
    PREFERRED_VISION_MODEL_IDS.find(
      (modelId) =>
        allowedModelIds.has(modelId) && modelCapabilities[modelId]?.vision
    ) ?? chatModels.find((model) => modelCapabilities[model.id]?.vision)?.id;

  if (!visionModelId) {
    console.warn("[CHAT_API] image request has no configured vision model", {
      requestedModelId,
    });
    return requestedModelId;
  }

  console.log("[CHAT_API] routing image request to vision model", {
    requestedModelId,
    selectedModelId: visionModelId,
  });

  return visionModelId;
}

function sanitizeMessagesForModel(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => {
    if (message.role !== "user") {
      return message;
    }

    type MessagePart = ChatMessage["parts"][number];
    const sanitizedParts: MessagePart[] = message.parts.flatMap(
      (part): MessagePart[] => {
        if (part.type !== "file") {
          return [part];
        }

        const filePart = part as typeof part & {
          filename?: string;
          name?: string;
          mediaType?: string;
          url?: string;
        };

        if (
          filePart.mediaType &&
          MODEL_SUPPORTED_FILE_MEDIA_TYPES.has(filePart.mediaType)
        ) {
          return [part];
        }

        const name = filePart.filename ?? filePart.name ?? "uploaded-file";
        const mediaType = filePart.mediaType ?? "application/octet-stream";
        return [
          {
            type: "text",
            text: `[Attached file: ${name} (${mediaType})${filePart.url ? ` at ${filePart.url}` : ""}]`,
          },
        ];
      }
    );

    return { ...message, parts: sanitizedParts } as ChatMessage;
  });
}

export async function POST(request: Request) {
  let requestBody: PostRequestBody;

  try {
    const json = await request.json();
    const parsed = postRequestBodySchema.safeParse(json);

    if (!parsed.success) {
      console.warn("[CHAT_API] invalid request body", {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      });
      return new ChatbotError(
        "bad_request:api",
        "Invalid chat request payload."
      ).toResponse();
    }

    requestBody = parsed.data;
  } catch (error) {
    console.warn("[CHAT_API] failed to read request body", {
      error: error instanceof Error ? error.message : String(error),
    });
    return new ChatbotError("bad_request:api").toResponse();
  }

  try {
    const { id, message, messages, selectedChatModel, selectedVisibilityType } =
      requestBody;

    const [, session] = await Promise.all([
      checkBotId().catch(() => null),
      auth(),
    ]);

    if (!session?.user) {
      return new ChatbotError("unauthorized:chat").toResponse();
    }

    const chatModel = allowedModelIds.has(selectedChatModel)
      ? selectedChatModel
      : DEFAULT_CHAT_MODEL;

    await checkIpRateLimit(ipAddress(request));

    const userType: UserType = session.user.type;

    const messageCount = await getMessageCountByUserId({
      id: session.user.id,
      differenceInHours: 1,
    });

    if (messageCount > entitlementsByUserType[userType].maxMessagesPerHour) {
      return new ChatbotError("rate_limit:chat").toResponse();
    }

    const isToolApprovalFlow = Boolean(messages);

    const chat = await getChatById({ id });
    let messagesFromDb: DBMessage[] = [];
    let titlePromise: Promise<string> | null = null;

    if (chat) {
      if (chat.userId !== session.user.id) {
        return new ChatbotError("forbidden:chat").toResponse();
      }
      messagesFromDb = await getMessagesByChatId({ id });
    } else if (message?.role === "user") {
      await saveChat({
        id,
        userId: session.user.id,
        title: "New chat",
        visibility: selectedVisibilityType,
      });
      titlePromise = generateTitleFromUserMessage({ message });
    }

    let uiMessages: ChatMessage[];

    if (isToolApprovalFlow && messages) {
      const dbMessages = convertToUIMessages(messagesFromDb);
      const approvalStates = new Map(
        messages.flatMap(
          (m) =>
            m.parts
              ?.filter(
                (p: Record<string, unknown>) =>
                  p.state === "approval-responded" ||
                  p.state === "output-denied"
              )
              .map((p: Record<string, unknown>) => [
                String(p.toolCallId ?? ""),
                p,
              ]) ?? []
        )
      );
      uiMessages = dbMessages.map((msg) => ({
        ...msg,
        parts: msg.parts.map((part) => {
          if (
            "toolCallId" in part &&
            approvalStates.has(String(part.toolCallId))
          ) {
            return { ...part, ...approvalStates.get(String(part.toolCallId)) };
          }
          return part;
        }),
      })) as ChatMessage[];
    } else {
      uiMessages = [
        ...convertToUIMessages(messagesFromDb),
        message as ChatMessage,
      ];
    }

    const { longitude, latitude, city, country } = geolocation(request);

    const requestHints: RequestHints = {
      longitude,
      latitude,
      city,
      country,
    };

    if (message?.role === "user") {
      await saveMessages({
        messages: [
          {
            chatId: id,
            id: message.id,
            role: "user",
            parts: message.parts,
            attachments: [],
            createdAt: new Date(),
          },
        ],
      });
    }

    const modelCapabilities = await getCapabilities();
    const effectiveChatModel = selectChatModelForMessages({
      modelCapabilities,
      requestedModelId: chatModel,
      uiMessages,
    });
    const modelConfig = chatModels.find((m) => m.id === effectiveChatModel);
    const capabilities = modelCapabilities[effectiveChatModel];
    const isReasoningModel = capabilities?.reasoning === true;
    const supportsTools = capabilities?.tools === true;

    const modelMessages = await convertToModelMessages(
      sanitizeMessagesForModel(uiMessages)
    );

    const stream = createUIMessageStream({
      originalMessages: isToolApprovalFlow ? uiMessages : undefined,
      execute: async ({ writer: dataStream }) => {
        const registryTools = buildRegistryTools({
          session,
          dataStream,
          recentFiles: getRecentUserFiles(uiMessages),
          modelId: effectiveChatModel,
        });

        const result = streamText({
          model: getLanguageModel(effectiveChatModel),
          system: systemPrompt({ requestHints, supportsTools }),
          messages: modelMessages,
          stopWhen: stepCountIs(5),
          experimental_activeTools:
            isReasoningModel && !supportsTools
              ? []
              : ([
                  "getWeather",
                  "createDocument",
                  "editDocument",
                  "updateDocument",
                  "requestSuggestions",
                  ...toolIds,
                ] as never),
          providerOptions: {
            ...(modelConfig?.gatewayOrder && {
              gateway: { order: modelConfig.gatewayOrder },
            }),
            ...(modelConfig?.reasoningEffort && {
              openai: { reasoningEffort: modelConfig.reasoningEffort },
            }),
          },
          tools: {
            getWeather,
            createDocument: createDocument({
              session,
              dataStream,
              modelId: effectiveChatModel,
            }),
            editDocument: editDocument({ dataStream, session }),
            updateDocument: updateDocument({
              session,
              dataStream,
              modelId: effectiveChatModel,
            }),
            requestSuggestions: requestSuggestions({
              session,
              dataStream,
              modelId: effectiveChatModel,
            }),
            ...registryTools,
          },
          experimental_telemetry: {
            isEnabled: isProductionEnvironment,
            functionId: "stream-text",
          },
        });

        dataStream.merge(
          result.toUIMessageStream({ sendReasoning: isReasoningModel })
        );

        if (titlePromise) {
          const title = await titlePromise;
          dataStream.write({ type: "data-chat-title", data: title });
          updateChatTitleById({ chatId: id, title });
        }
      },
      generateId: generateUUID,
      onFinish: async ({ messages: finishedMessages }) => {
        if (isToolApprovalFlow) {
          for (const finishedMsg of finishedMessages) {
            const existingMsg = uiMessages.find((m) => m.id === finishedMsg.id);
            if (existingMsg) {
              await updateMessage({
                id: finishedMsg.id,
                parts: finishedMsg.parts,
              });
            } else {
              await saveMessages({
                messages: [
                  {
                    id: finishedMsg.id,
                    role: finishedMsg.role,
                    parts: finishedMsg.parts,
                    createdAt: new Date(),
                    attachments: [],
                    chatId: id,
                  },
                ],
              });
            }
          }
        } else if (finishedMessages.length > 0) {
          await saveMessages({
            messages: finishedMessages.map((currentMessage) => ({
              id: currentMessage.id,
              role: currentMessage.role,
              parts: currentMessage.parts,
              createdAt: new Date(),
              attachments: [],
              chatId: id,
            })),
          });
        }
      },
      onError: (error) => {
        if (
          error instanceof Error &&
          error.message?.includes(
            "AI Gateway requires a valid credit card on file to service requests"
          )
        ) {
          return "AI Gateway requires a valid credit card on file to service requests. Please visit https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%3Fmodal%3Dadd-credit-card to add a card and unlock your free credits.";
        }
        return "Oops, an error occurred!";
      },
    });

    return createUIMessageStreamResponse({
      stream,
      async consumeSseStream({ stream: sseStream }) {
        if (!process.env.REDIS_URL) {
          return;
        }
        try {
          const streamContext = getStreamContext();
          if (streamContext) {
            const streamId = generateId();
            await createStreamId({ streamId, chatId: id });
            await streamContext.createNewResumableStream(
              streamId,
              () => sseStream
            );
          }
        } catch (_) {
          /* non-critical */
        }
      },
    });
  } catch (error) {
    const vercelId = request.headers.get("x-vercel-id");

    if (error instanceof ChatbotError) {
      return error.toResponse();
    }

    if (
      error instanceof Error &&
      error.message?.includes(
        "AI Gateway requires a valid credit card on file to service requests"
      )
    ) {
      return new ChatbotError("bad_request:activate_gateway").toResponse();
    }

    console.error("Unhandled error in chat API:", error, { vercelId });
    return new ChatbotError("offline:chat").toResponse();
  }
}

export async function DELETE(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");

  if (!id) {
    return new ChatbotError("bad_request:api").toResponse();
  }

  const session = await auth();

  if (!session?.user) {
    return new ChatbotError("unauthorized:chat").toResponse();
  }

  const chat = await getChatById({ id });

  if (chat?.userId !== session.user.id) {
    return new ChatbotError("forbidden:chat").toResponse();
  }

  const deletedChat = await deleteChatById({ id });

  return Response.json(deletedChat, { status: 200 });
}
