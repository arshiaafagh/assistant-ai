import { cookies } from "next/headers";
import Script from "next/script";
import { Suspense } from "react";
import { Toaster } from "sonner";
import { AppSidebar } from "@/components/chat/app-sidebar";
import { ChatShellGate } from "@/components/chat/chat-shell-gate";
import { DataStreamProvider } from "@/components/chat/data-stream-provider";
import { TaskRunsProvider } from "@/components/chat/task-runs-provider";
import { ToolRunsProvider } from "@/components/chat/tool-runs-provider";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { ActiveChatProvider } from "@/hooks/use-active-chat";
import { auth } from "../(auth)/auth";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Script
        src="https://cdn.jsdelivr.net/pyodide/v0.23.4/full/pyodide.js"
        strategy="lazyOnload"
      />
      <DataStreamProvider>
        <ToolRunsProvider>
          <TaskRunsProvider>
            <Suspense fallback={<div className="flex h-dvh bg-sidebar" />}>
              <SidebarShell>{children}</SidebarShell>
            </Suspense>
          </TaskRunsProvider>
        </ToolRunsProvider>
      </DataStreamProvider>
    </>
  );
}

async function SidebarShell({ children }: { children: React.ReactNode }) {
  const [session, cookieStore] = await Promise.all([auth(), cookies()]);
  const isCollapsed = cookieStore.get("sidebar_state")?.value !== "true";

  return (
    <SidebarProvider defaultOpen={!isCollapsed}>
      <AppSidebar user={session?.user} />
      <SidebarInset>
        <Toaster
          position="top-center"
          theme="system"
          toastOptions={{
            className:
              "!bg-card !text-foreground !border !border-border !shadow-none !rounded-md",
          }}
        />
        <Suspense fallback={<div className="flex h-dvh" />}>
          <ActiveChatProvider>
            <ChatShellGate>{children}</ChatShellGate>
          </ActiveChatProvider>
        </Suspense>
      </SidebarInset>
    </SidebarProvider>
  );
}
