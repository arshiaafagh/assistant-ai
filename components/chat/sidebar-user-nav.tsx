"use client";

import { ChevronUp } from "lucide-react";
import { useRouter } from "next/navigation";
import type { User } from "next-auth";
import { signOut, useSession } from "next-auth/react";
import { useTheme } from "next-themes";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { guestRegex } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { useSWRConfig } from "swr";
import { unstable_serialize } from "swr/infinite";
import { getChatHistoryPaginationKey } from "./sidebar-history";
import { LoaderIcon } from "./icons";
import { toast } from "./toast";

function initialsFor(email: string | null | undefined, isGuest: boolean) {
  if (isGuest) {
    return "G";
  }
  if (!email) {
    return "·";
  }
  const localPart = email.split("@")[0] ?? email;
  const segments = localPart
    .split(/[._\-+]+/)
    .filter(Boolean)
    .slice(0, 2);
  if (segments.length === 0) {
    return localPart.slice(0, 2).toUpperCase();
  }
  if (segments.length === 1) {
    return segments[0].slice(0, 2).toUpperCase();
  }
  return (segments[0][0] + segments[1][0]).toUpperCase();
}

export function SidebarUserNav({ user }: { user: User }) {
  const router = useRouter();
  const { data, status } = useSession();
  const { setTheme, resolvedTheme } = useTheme();
  const { mutate } = useSWRConfig();
  const [showDeleteAllDialog, setShowDeleteAllDialog] = useState(false);

  const isGuest = guestRegex.test(data?.user?.email ?? "");
  const initials = initialsFor(user.email, isGuest);

  const handleDeleteAll = () => {
    setShowDeleteAllDialog(false);
    router.replace("/");
    mutate(unstable_serialize(getChatHistoryPaginationKey), [], {
      revalidate: false,
    });

    fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/history`, {
      method: "DELETE",
    });

    toast({ type: "success", description: "All chats deleted" });
  };

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              {status === "loading" ? (
                <SidebarMenuButton className="h-9 justify-between rounded-sm bg-transparent px-1.5 text-sidebar-foreground/55 transition-colors duration-150 data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground">
                  <div className="flex flex-row items-center gap-2">
                    <div className="size-6 animate-pulse rounded-sm bg-sidebar-foreground/10" />
                    <span className="animate-pulse rounded-[4px] bg-sidebar-foreground/10 text-[13px] text-transparent">
                      Loading…
                    </span>
                  </div>
                  <div className="animate-spin text-sidebar-foreground/40">
                    <LoaderIcon />
                  </div>
                </SidebarMenuButton>
              ) : (
                <SidebarMenuButton
                  className={cn(
                    "h-9 justify-between rounded-sm bg-transparent px-1.5 text-sidebar-foreground/85 transition-colors duration-150",
                    "hover:bg-sidebar-accent hover:text-sidebar-foreground",
                    "data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                  )}
                  data-testid="user-nav-button"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <div
                      aria-hidden="true"
                      className="flex size-6 shrink-0 items-center justify-center rounded-sm border border-sidebar-border bg-sidebar text-[10.5px] font-medium tracking-[0.04em] text-sidebar-foreground/80"
                    >
                      {initials}
                    </div>
                    <span
                      className="truncate text-[13px]"
                      data-testid="user-email"
                    >
                      {isGuest ? "Guest" : user?.email}
                    </span>
                  </div>
                  <ChevronUp className="size-3.5 shrink-0 text-sidebar-foreground/45" />
                </SidebarMenuButton>
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className="w-(--radix-popper-anchor-width) rounded-md border border-border bg-popover text-popover-foreground shadow-none"
              data-testid="user-nav-menu"
              side="top"
            >
              <DropdownMenuItem
                className="cursor-pointer text-[13px]"
                data-testid="user-nav-item-theme"
                onSelect={() =>
                  setTheme(resolvedTheme === "dark" ? "light" : "dark")
                }
              >
                {`Switch to ${resolvedTheme === "light" ? "dark" : "light"} theme`}
              </DropdownMenuItem>
              {!isGuest && (
                <DropdownMenuItem
                  className="cursor-pointer text-[13px] text-destructive focus:bg-destructive/10 focus:text-destructive"
                  onSelect={(e) => {
                    e.preventDefault();
                    setShowDeleteAllDialog(true);
                  }}
                >
                  Delete all chats
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild data-testid="user-nav-item-auth">
                <button
                  className="w-full cursor-pointer text-[13px]"
                  onClick={() => {
                    if (status === "loading") {
                      toast({
                        type: "error",
                        description:
                          "Checking authentication status, please try again.",
                      });
                      return;
                    }

                    if (isGuest) {
                      router.push("/login");
                    } else {
                      signOut({
                        redirectTo: "/",
                      });
                    }
                  }}
                  type="button"
                >
                  {isGuest ? "Sign in" : "Sign out"}
                </button>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>

      <AlertDialog
        onOpenChange={setShowDeleteAllDialog}
        open={showDeleteAllDialog}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete all chats?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes every chat in your history. It cannot be
              undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleDeleteAll}
            >
              Delete all
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
