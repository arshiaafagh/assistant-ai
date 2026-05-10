"use client";

import type { UseChatHelpers } from "@ai-sdk/react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowUpRightIcon } from "lucide-react";
import { memo } from "react";
import { suggestions } from "@/lib/constants";
import type { ChatMessage } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { VisibilityType } from "./visibility-selector";

const EASE_OUT_QUINT: [number, number, number, number] = [0.22, 1, 0.36, 1];

type SuggestedActionsProps = {
  chatId: string;
  sendMessage: UseChatHelpers<ChatMessage>["sendMessage"];
  selectedVisibilityType: VisibilityType;
};

function PureSuggestedActions({ chatId, sendMessage }: SuggestedActionsProps) {
  const prefersReducedMotion = useReducedMotion();

  return (
    <div
      aria-label="Try one of these tasks"
      className="grid w-full grid-cols-1 gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-2"
      data-testid="suggested-actions"
      role="list"
    >
      {suggestions.map((suggestion, index) => (
        <motion.button
          animate={{ opacity: 1, y: 0 }}
          aria-label={`Use suggestion: ${suggestion}`}
          className={cn(
            "group/suggestion relative flex items-start gap-3 bg-card px-3.5 py-3 text-left",
            "text-[13px] leading-[1.5] text-muted-foreground",
            "transition-colors duration-150",
            "hover:bg-secondary hover:text-foreground",
            "focus-visible:bg-secondary focus-visible:text-foreground focus-visible:outline-none"
          )}
          initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
          key={suggestion}
          onClick={() => {
            window.history.pushState(
              {},
              "",
              `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/chat/${chatId}`
            );
            sendMessage({
              role: "user",
              parts: [{ type: "text", text: suggestion }],
            });
          }}
          role="listitem"
          transition={{
            delay: prefersReducedMotion ? 0 : 0.06 * index + 0.32,
            duration: prefersReducedMotion ? 0 : 0.4,
            ease: EASE_OUT_QUINT,
          }}
          type="button"
        >
          <span className="min-w-0 flex-1 text-balance">{suggestion}</span>
          <ArrowUpRightIcon
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/40 transition-colors duration-150 group-hover/suggestion:text-foreground/70 group-focus-visible/suggestion:text-foreground/70"
            strokeWidth={1.6}
          />
        </motion.button>
      ))}
    </div>
  );
}

export const SuggestedActions = memo(
  PureSuggestedActions,
  (prevProps, nextProps) => {
    if (prevProps.chatId !== nextProps.chatId) {
      return false;
    }
    if (prevProps.selectedVisibilityType !== nextProps.selectedVisibilityType) {
      return false;
    }

    return true;
  }
);
