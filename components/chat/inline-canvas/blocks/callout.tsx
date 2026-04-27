"use client";

import { AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { cn } from "@/lib/utils";

const TONE: Record<
  "info" | "warning" | "success" | "neutral",
  { Icon: typeof Info; iconClass: string; bgClass: string }
> = {
  info: {
    Icon: Info,
    iconClass: "text-sky-400",
    bgClass: "bg-sky-500/10 border-sky-500/30",
  },
  warning: {
    Icon: AlertTriangle,
    iconClass: "text-amber-400",
    bgClass: "bg-amber-500/10 border-amber-500/30",
  },
  success: {
    Icon: CheckCircle2,
    iconClass: "text-emerald-400",
    bgClass: "bg-emerald-500/10 border-emerald-500/30",
  },
  neutral: {
    Icon: Info,
    iconClass: "text-muted-foreground",
    bgClass: "bg-muted/40 border-border/60",
  },
};

export function Callout({
  tone,
  title,
  content,
}: {
  tone: "info" | "warning" | "success" | "neutral";
  title?: string;
  content: string;
}) {
  const { Icon, iconClass, bgClass } = TONE[tone];
  return (
    <div
      className={cn(
        "flex gap-2.5 rounded-[8px] border px-3 py-2.5 text-[13px]",
        bgClass
      )}
    >
      <Icon
        className={cn("mt-0.5 size-4 shrink-0", iconClass)}
        strokeWidth={1.75}
      />
      <div className="flex flex-col gap-0.5">
        {title && <div className="font-medium text-foreground">{title}</div>}
        <div className="text-foreground/85 leading-snug">{content}</div>
      </div>
    </div>
  );
}
