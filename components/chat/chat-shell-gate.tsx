"use client";

import { usePathname } from "next/navigation";
import { ChatShell } from "./shell";

/**
 * Renders ChatShell only on chat routes.
 * Task pages (and any future full-page routes) get {children} full-screen
 * without ChatShell competing for viewport height.
 */
export function ChatShellGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isChatRoute = !pathname.startsWith("/tasks");

  return (
    <>
      {isChatRoute && <ChatShell />}
      {children}
    </>
  );
}
