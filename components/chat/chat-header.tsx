"use client";

import { PanelLeftIcon } from "lucide-react";
import { memo } from "react";
import { Button } from "@/components/ui/button";
import { useSidebar } from "@/components/ui/sidebar";
import { useActiveChat } from "@/hooks/use-active-chat";
import { cn } from "@/lib/utils";
import { VisibilitySelector, type VisibilityType } from "./visibility-selector";

function PureChatHeader({
  chatId,
  selectedVisibilityType,
  isReadonly,
}: {
  chatId: string;
  selectedVisibilityType: VisibilityType;
  isReadonly: boolean;
}) {
  const { state, toggleSidebar, isMobile } = useSidebar();
  const { lastModelUsed } = useActiveChat();

  // When the sidebar is open on desktop, the sidebar already provides the OI
  // wordmark. Keeping this header empty on desktop preserves a calm canvas.
  const showLeading = state === "collapsed" || isMobile;

  return (
    <header
      className={cn(
        "sticky top-0 z-10 flex h-12 items-center gap-1 bg-sidebar/95 px-2 backdrop-blur-[2px]",
        "md:px-3"
      )}
    >
      {showLeading && (
        <Button
          aria-label="Open sidebar"
          className="size-7 rounded-sm text-foreground/65 hover:bg-sidebar-accent hover:text-foreground"
          onClick={toggleSidebar}
          size="icon-sm"
          variant="ghost"
        >
          <PanelLeftIcon className="size-4" />
        </Button>
      )}

      <div className="ml-auto flex items-center gap-1">
        {lastModelUsed && (
          <span
            className="hidden items-center px-2 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground/70 md:inline-flex"
            title={`Last response by ${lastModelUsed.label} — model selected automatically per turn.`}
          >
            {lastModelUsed.label}
          </span>
        )}
        {!isReadonly && (
          <VisibilitySelector
            chatId={chatId}
            selectedVisibilityType={selectedVisibilityType}
          />
        )}
      </div>
    </header>
  );
}

export const ChatHeader = memo(PureChatHeader, (prevProps, nextProps) => {
  return (
    prevProps.chatId === nextProps.chatId &&
    prevProps.selectedVisibilityType === nextProps.selectedVisibilityType &&
    prevProps.isReadonly === nextProps.isReadonly
  );
});
