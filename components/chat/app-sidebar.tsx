"use client";

import { ListChecksIcon, PanelLeftIcon, PenSquareIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import type { User } from "next-auth";
import {
  getChatHistoryPaginationKey as _getChatHistoryPaginationKey,
  SidebarHistory,
} from "@/components/chat/sidebar-history";
import { SidebarUserNav } from "@/components/chat/sidebar-user-nav";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

// Re-export for callers that imported pagination key from this module.
export const getChatHistoryPaginationKey = _getChatHistoryPaginationKey;

export function AppSidebar({ user }: { user: User | undefined }) {
  const router = useRouter();
  const pathname = usePathname();
  const { setOpenMobile, toggleSidebar, state } = useSidebar();
  const isCollapsed = state === "collapsed";
  const isHomeActive = pathname === "/";

  const navRows: Array<{
    key: string;
    label: string;
    icon: React.ReactNode;
    onSelect: () => void;
    isActive: boolean;
  }> = [
    {
      key: "new",
      label: "New chat",
      icon: <PenSquareIcon className="size-4" />,
      onSelect: () => {
        setOpenMobile(false);
        router.push("/");
      },
      isActive: isHomeActive,
    },
  ];

  if (user) {
    navRows.push({
      key: "tasks",
      label: "Tasks",
      icon: <ListChecksIcon className="size-4" />,
      onSelect: () => {
        setOpenMobile(false);
        router.push("/tasks");
      },
      isActive: pathname?.startsWith("/tasks") === true,
    });
  }

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpenMobile(false);
        router.push("/");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [router, setOpenMobile]);

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="px-2 pt-3 pb-1">
        <SidebarMenu>
          <SidebarMenuItem className="flex flex-row items-center justify-between gap-1">
            <div className="group/wordmark relative flex items-center justify-center">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link
                    aria-label="OI — home"
                    className={cn(
                      "relative inline-flex h-8 items-center justify-center rounded-sm px-2 outline-none transition-colors",
                      "text-foreground hover:bg-sidebar-accent",
                      "focus-visible:ring-1 focus-visible:ring-foreground",
                      // hide the wordmark on hover when collapsed so the toggle can take its place
                      "group-data-[collapsible=icon]:group-hover/wordmark:opacity-0"
                    )}
                    href="/"
                    onClick={() => setOpenMobile(false)}
                  >
                    <span
                      className={cn(
                        "font-display text-[20px] leading-none tracking-[-0.01em]",
                        "group-data-[collapsible=icon]:text-[17px]"
                      )}
                    >
                      OI
                    </span>
                  </Link>
                </TooltipTrigger>
                <TooltipContent side="right">OI — home</TooltipContent>
              </Tooltip>

              {/* Collapsed-only swap: hover the wordmark to reveal the panel toggle. */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    aria-label="Open sidebar"
                    className={cn(
                      "pointer-events-none absolute inset-0 inline-flex h-8 w-8 items-center justify-center rounded-sm opacity-0 transition-opacity",
                      "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground",
                      "group-data-[collapsible=icon]:group-hover/wordmark:pointer-events-auto",
                      "group-data-[collapsible=icon]:group-hover/wordmark:opacity-100"
                    )}
                    onClick={() => toggleSidebar()}
                    type="button"
                  >
                    <PanelLeftIcon className="size-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent className="hidden md:block" side="right">
                  Open sidebar
                </TooltipContent>
              </Tooltip>
            </div>

            <div className="group-data-[collapsible=icon]:hidden">
              <SidebarTrigger
                aria-label="Collapse sidebar"
                className="size-7 rounded-sm text-sidebar-foreground/60 transition-colors duration-150 hover:bg-sidebar-accent hover:text-sidebar-foreground"
              />
            </div>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup className="pt-1">
          <SidebarGroupContent>
            <SidebarMenu>
              {navRows.map((row) => (
                <SidebarMenuItem key={row.key}>
                  <SidebarMenuButton
                    className={cn(
                      "h-8 rounded-sm px-2 text-[13px] text-sidebar-foreground/70",
                      "transition-colors duration-150",
                      "hover:bg-sidebar-accent hover:text-sidebar-foreground",
                      "data-[active=true]:bg-sidebar-accent",
                      "data-[active=true]:text-sidebar-accent-foreground",
                      "data-[active=true]:font-medium"
                    )}
                    isActive={row.isActive}
                    onClick={row.onSelect}
                    tooltip={row.label}
                  >
                    {row.icon}
                    <span className="truncate">{row.label}</span>
                    {row.key === "new" && !isCollapsed ? (
                      <kbd
                        aria-hidden="true"
                        className={cn(
                          "ml-auto inline-flex h-5 select-none items-center gap-0.5 rounded-[4px] border border-sidebar-border px-1.5",
                          "font-mono text-[10px] tracking-wide text-sidebar-foreground/55"
                        )}
                      >
                        <span aria-hidden="true">⌘</span>K
                      </kbd>
                    ) : null}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <div
          aria-hidden="true"
          className="mx-2 my-1 h-px bg-sidebar-border group-data-[collapsible=icon]:hidden"
        />

        <SidebarHistory user={user} />
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border px-2 pt-2 pb-3">
        {user ? (
          <SidebarUserNav user={user} />
        ) : (
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                asChild
                className={cn(
                  "h-8 rounded-sm px-2 text-[13px] text-sidebar-foreground/70",
                  "transition-colors duration-150",
                  "hover:bg-sidebar-accent hover:text-sidebar-foreground"
                )}
                tooltip="Sign in"
              >
                <Link href="/login" onClick={() => setOpenMobile(false)}>
                  <span className="truncate">Sign in</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        )}
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
