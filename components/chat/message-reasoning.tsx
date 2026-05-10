"use client";

import { useEffect, useState } from "react";
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "../ai-elements/reasoning";

type MessageReasoningProps = {
  isLoading: boolean;
  reasoning: string;
};

function formatReasoningLabel(isStreaming: boolean, duration?: number) {
  if (isStreaming || duration === 0) {
    return <span className="text-muted-foreground">Reasoning</span>;
  }
  if (duration === undefined) {
    return <span className="text-muted-foreground">Reasoned</span>;
  }
  return (
    <span className="text-muted-foreground">
      Reasoned for {duration}s
    </span>
  );
}

export function MessageReasoning({
  isLoading,
  reasoning,
}: MessageReasoningProps) {
  const [hasBeenStreaming, setHasBeenStreaming] = useState(isLoading);

  useEffect(() => {
    if (isLoading) {
      setHasBeenStreaming(true);
    }
  }, [isLoading]);

  return (
    <Reasoning
      data-testid="message-reasoning"
      defaultOpen={hasBeenStreaming}
      isStreaming={isLoading}
    >
      <ReasoningTrigger
        className="text-[12px] uppercase tracking-[0.06em] text-muted-foreground/70 hover:text-foreground"
        getThinkingMessage={formatReasoningLabel}
      />
      <ReasoningContent>{reasoning}</ReasoningContent>
    </Reasoning>
  );
}
