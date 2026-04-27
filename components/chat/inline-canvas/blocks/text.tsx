"use client";

import { cn } from "@/lib/utils";

const LEVEL_CLASS: Record<
  "heading" | "subheading" | "body" | "caption",
  string
> = {
  heading: "text-[15px] font-medium text-foreground",
  subheading: "text-[13px] font-medium text-foreground",
  body: "text-[13px] leading-[1.65] text-foreground/90",
  caption: "text-xs text-muted-foreground",
};

export function TextBlock({
  level,
  content,
}: {
  level: "heading" | "subheading" | "body" | "caption";
  content: string;
}) {
  return <div className={cn("px-1", LEVEL_CLASS[level])}>{content}</div>;
}
