"use client";
import type { UseChatHelpers } from "@ai-sdk/react";
import type { Vote } from "@/lib/db/schema";
import type { CanvasSpec } from "@/lib/tools/inline-canvas/spec";
import { isRegisteredToolId } from "@/lib/tools/manifest";
import type { ChatMessage } from "@/lib/types";
import { cn, sanitizeText } from "@/lib/utils";
import { MessageContent, MessageResponse } from "../ai-elements/message";
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
} from "../ai-elements/tool";
import { useDataStream } from "./data-stream-provider";
import { DocumentToolResult } from "./document";
import { DocumentPreview } from "./document-preview";
import {
  InlineCanvas,
  InlineCanvasSkeleton,
} from "./inline-canvas/inline-canvas";
import { MessageActions } from "./message-actions";
import { MessageReasoning } from "./message-reasoning";
import { PreviewAttachment } from "./preview-attachment";
import { ToolRun } from "./tool-run";
import { Weather } from "./weather";

function AssistantMark() {
  return (
    <div
      aria-hidden="true"
      className="flex h-[calc(13px*1.65)] shrink-0 items-center"
    >
      <div className="flex size-6 items-center justify-center rounded-sm border border-border bg-card text-[10.5px] font-medium tracking-[0.04em] text-foreground/85">
        OI
      </div>
    </div>
  );
}

function ThinkingDots() {
  return (
    <div
      aria-label="OI is working"
      className="flex h-[calc(13px*1.65)] items-center gap-1.5 text-[13px] leading-[1.65] text-muted-foreground"
      role="status"
    >
      <div className="flex items-center gap-1">
        <span className="thinking-dot block size-1 rounded-full bg-muted-foreground/60" />
        <span
          className="thinking-dot block size-1 rounded-full bg-muted-foreground/60"
          style={{ animationDelay: "0.15s" }}
        />
        <span
          className="thinking-dot block size-1 rounded-full bg-muted-foreground/60"
          style={{ animationDelay: "0.3s" }}
        />
      </div>
      <span className="font-medium uppercase tracking-[0.08em] text-[11px] text-muted-foreground/65">
        Running
      </span>
    </div>
  );
}

const PurePreviewMessage = ({
  addToolApprovalResponse,
  chatId,
  message,
  vote,
  isLoading,
  setMessages: _setMessages,
  regenerate: _regenerate,
  isReadonly,
  requiresScrollPadding: _requiresScrollPadding,
  onEdit,
}: {
  addToolApprovalResponse: UseChatHelpers<ChatMessage>["addToolApprovalResponse"];
  chatId: string;
  message: ChatMessage;
  vote: Vote | undefined;
  isLoading: boolean;
  setMessages: UseChatHelpers<ChatMessage>["setMessages"];
  regenerate: UseChatHelpers<ChatMessage>["regenerate"];
  isReadonly: boolean;
  requiresScrollPadding: boolean;
  onEdit?: (message: ChatMessage) => void;
}) => {
  const attachmentsFromMessage = message.parts.filter(
    (part) => part.type === "file"
  );

  useDataStream();

  const isUser = message.role === "user";
  const isAssistant = message.role === "assistant";

  const hasAnyContent = message.parts?.some(
    (part) =>
      (part.type === "text" && part.text?.trim().length > 0) ||
      (part.type === "reasoning" &&
        "text" in part &&
        part.text?.trim().length > 0) ||
      part.type.startsWith("tool-")
  );
  const isThinking = isAssistant && isLoading && !hasAnyContent;

  const attachments = attachmentsFromMessage.length > 0 && (
    <div
      className="flex flex-row justify-end gap-2"
      data-testid={"message-attachments"}
    >
      {attachmentsFromMessage.map((attachment) => (
        <PreviewAttachment
          attachment={{
            name:
              attachment.filename ??
              (attachment as typeof attachment & { name?: string }).name ??
              "file",
            contentType: attachment.mediaType,
            url: attachment.url,
          }}
          key={attachment.url}
        />
      ))}
    </div>
  );

  const mergedReasoning = message.parts?.reduce(
    (acc, part) => {
      if (part.type === "reasoning" && part.text?.trim().length > 0) {
        return {
          text: acc.text ? `${acc.text}\n\n${part.text}` : part.text,
          isStreaming: "state" in part ? part.state === "streaming" : false,
          rendered: false,
        };
      }
      return acc;
    },
    { text: "", isStreaming: false, rendered: false }
  ) ?? { text: "", isStreaming: false, rendered: false };

  const parts = message.parts?.map((part, index) => {
    const { type } = part;
    const key = `message-${message.id}-part-${index}`;

    if (type === "reasoning") {
      if (!mergedReasoning.rendered && mergedReasoning.text) {
        mergedReasoning.rendered = true;
        return (
          <MessageReasoning
            isLoading={isLoading || mergedReasoning.isStreaming}
            key={key}
            reasoning={mergedReasoning.text}
          />
        );
      }
      return null;
    }

    if (type === "text") {
      return (
        <MessageContent
          className={cn("text-[14px] leading-[1.65]", {
            "w-fit max-w-[min(80%,56ch)] overflow-hidden break-words rounded-md bg-secondary px-3 py-2 text-foreground/90":
              message.role === "user",
            "max-w-[70ch]": message.role === "assistant",
          })}
          data-testid="message-content"
          key={key}
        >
          <MessageResponse>{sanitizeText(part.text)}</MessageResponse>
        </MessageContent>
      );
    }

    if (type === "dynamic-tool") {
      const dynPart = part as {
        toolName: string;
        toolCallId: string;
        state: string;
        input?: unknown;
        output?: unknown;
        errorText?: string;
      };
      if (isRegisteredToolId(dynPart.toolName)) {
        if (dynPart.toolName === "render-canvas") {
          const spec = (dynPart.output as { spec?: CanvasSpec } | undefined)
            ?.spec;
          if (dynPart.state === "output-available" && spec) {
            return <InlineCanvas key={dynPart.toolCallId} spec={spec} />;
          }
          return (
            <InlineCanvasSkeleton
              key={dynPart.toolCallId}
              state={dynPart.state}
            />
          );
        }
        const dynSpec = (dynPart.output as { spec?: CanvasSpec } | undefined)
          ?.spec;
        return (
          <div className="flex flex-col gap-3" key={dynPart.toolCallId}>
            <ToolRun
              errorText={dynPart.errorText}
              result={dynPart.output}
              runId={dynPart.toolCallId}
              toolId={dynPart.toolName}
              toolState={dynPart.state}
            />
            {dynSpec && dynPart.state === "output-available" && (
              <InlineCanvas spec={dynSpec} />
            )}
          </div>
        );
      }
      return null;
    }

    if (type.startsWith("tool-")) {
      const registryToolId = type.slice("tool-".length);
      if (isRegisteredToolId(registryToolId)) {
        const toolCallPart = part as {
          toolCallId: string;
          state: string;
          output?: unknown;
          errorText?: string;
        };
        if (registryToolId === "render-canvas") {
          const spec = (
            toolCallPart.output as { spec?: CanvasSpec } | undefined
          )?.spec;
          if (toolCallPart.state === "output-available" && spec) {
            return <InlineCanvas key={toolCallPart.toolCallId} spec={spec} />;
          }
          return (
            <InlineCanvasSkeleton
              key={toolCallPart.toolCallId}
              state={toolCallPart.state}
            />
          );
        }
        const partSpec = (
          toolCallPart.output as { spec?: CanvasSpec } | undefined
        )?.spec;
        return (
          <div className="flex flex-col gap-3" key={toolCallPart.toolCallId}>
            <ToolRun
              errorText={toolCallPart.errorText}
              result={toolCallPart.output}
              runId={toolCallPart.toolCallId}
              toolId={registryToolId}
              toolState={toolCallPart.state}
            />
            {partSpec && toolCallPart.state === "output-available" && (
              <InlineCanvas spec={partSpec} />
            )}
          </div>
        );
      }
    }

    if (type === "tool-getWeather") {
      const { toolCallId, state } = part;
      const approvalId = (part as { approval?: { id: string } }).approval?.id;
      const isDenied =
        state === "output-denied" ||
        (state === "approval-responded" &&
          (part as { approval?: { approved?: boolean } }).approval?.approved ===
            false);
      const widthClass = "w-[min(100%,450px)]";

      if (state === "output-available") {
        return (
          <div className={widthClass} key={toolCallId}>
            <Weather weatherAtLocation={part.output} />
          </div>
        );
      }

      if (isDenied) {
        return (
          <div className={widthClass} key={toolCallId}>
            <Tool className="w-full" defaultOpen={true}>
              <ToolHeader state="output-denied" type="tool-getWeather" />
              <ToolContent>
                <div className="px-4 py-3 text-muted-foreground text-sm">
                  Weather lookup was denied.
                </div>
              </ToolContent>
            </Tool>
          </div>
        );
      }

      if (state === "approval-responded") {
        return (
          <div className={widthClass} key={toolCallId}>
            <Tool className="w-full" defaultOpen={true}>
              <ToolHeader state={state} type="tool-getWeather" />
              <ToolContent>
                <ToolInput input={part.input} />
              </ToolContent>
            </Tool>
          </div>
        );
      }

      return (
        <div className={widthClass} key={toolCallId}>
          <Tool className="w-full" defaultOpen={true}>
            <ToolHeader state={state} type="tool-getWeather" />
            <ToolContent>
              {(state === "input-available" ||
                state === "approval-requested") && (
                <ToolInput input={part.input} />
              )}
              {state === "approval-requested" && approvalId && (
                <div className="flex items-center justify-end gap-2 border-t px-4 py-3">
                  <button
                    className="rounded-md px-3 py-1.5 text-muted-foreground text-sm transition-colors hover:bg-muted hover:text-foreground"
                    onClick={() => {
                      addToolApprovalResponse({
                        id: approvalId,
                        approved: false,
                        reason: "User denied weather lookup",
                      });
                    }}
                    type="button"
                  >
                    Deny
                  </button>
                  <button
                    className="rounded-md bg-primary px-3 py-1.5 text-primary-foreground text-sm transition-colors hover:bg-primary/90"
                    onClick={() => {
                      addToolApprovalResponse({
                        id: approvalId,
                        approved: true,
                      });
                    }}
                    type="button"
                  >
                    Allow
                  </button>
                </div>
              )}
            </ToolContent>
          </Tool>
        </div>
      );
    }

    if (type === "tool-createDocument") {
      const { toolCallId } = part;

      if (part.output && "error" in part.output) {
        return (
          <div
            className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-500 dark:bg-red-950/50"
            key={toolCallId}
          >
            Error creating document: {String(part.output.error)}
          </div>
        );
      }

      return (
        <DocumentPreview
          isReadonly={isReadonly}
          key={toolCallId}
          result={part.output}
        />
      );
    }

    if (type === "tool-updateDocument") {
      const { toolCallId } = part;

      if (part.output && "error" in part.output) {
        return (
          <div
            className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-500 dark:bg-red-950/50"
            key={toolCallId}
          >
            Error updating document: {String(part.output.error)}
          </div>
        );
      }

      return (
        <div className="relative" key={toolCallId}>
          <DocumentPreview
            args={{ ...part.output, isUpdate: true }}
            isReadonly={isReadonly}
            result={part.output}
          />
        </div>
      );
    }

    if (type === "tool-requestSuggestions") {
      const { toolCallId, state } = part;

      return (
        <Tool
          className="w-[min(100%,450px)]"
          defaultOpen={true}
          key={toolCallId}
        >
          <ToolHeader state={state} type="tool-requestSuggestions" />
          <ToolContent>
            {state === "input-available" && <ToolInput input={part.input} />}
            {state === "output-available" && (
              <ToolOutput
                errorText={undefined}
                output={
                  "error" in part.output ? (
                    <div className="rounded border p-2 text-red-500">
                      Error: {String(part.output.error)}
                    </div>
                  ) : (
                    <DocumentToolResult
                      isReadonly={isReadonly}
                      result={part.output}
                      type="request-suggestions"
                    />
                  )
                }
              />
            )}
          </ToolContent>
        </Tool>
      );
    }

    return null;
  });

  const actions = !isReadonly && (
    <MessageActions
      chatId={chatId}
      isLoading={isLoading}
      key={`action-${message.id}`}
      message={message}
      onEdit={onEdit ? () => onEdit(message) : undefined}
      vote={vote}
    />
  );

  const content = isThinking ? (
    <ThinkingDots />
  ) : (
    <>
      {attachments}
      {parts}
      {actions}
    </>
  );

  return (
    <div
      className={cn(
        "group/message w-full",
        !isAssistant && "animate-[fade-up_0.25s_cubic-bezier(0.22,1,0.36,1)]"
      )}
      data-role={message.role}
      data-testid={`message-${message.role}`}
    >
      <div
        className={cn(
          isUser ? "flex flex-col items-end gap-2" : "flex items-start gap-3"
        )}
      >
        {isAssistant && <AssistantMark />}
        {isAssistant ? (
          <div className="flex min-w-0 flex-1 flex-col gap-2">{content}</div>
        ) : (
          content
        )}
      </div>
    </div>
  );
};

export const PreviewMessage = PurePreviewMessage;

export const ThinkingMessage = () => {
  return (
    <div
      className="group/message w-full"
      data-role="assistant"
      data-testid="message-assistant-loading"
    >
      <div className="flex items-start gap-3">
        <AssistantMark />
        <ThinkingDots />
      </div>
    </div>
  );
};
