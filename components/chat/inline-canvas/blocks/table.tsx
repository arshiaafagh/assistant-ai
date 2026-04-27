"use client";

import { cn } from "@/lib/utils";

type Column = {
  key: string;
  label: string;
  align?: "left" | "right" | "center";
};

export function TableBlock({
  title,
  columns,
  rows,
}: {
  title?: string;
  columns: Column[];
  rows: Record<string, string | number>[];
}) {
  return (
    <div className="w-full">
      {title && (
        <div className="px-1 pb-2 text-[13px] font-medium text-foreground">
          {title}
        </div>
      )}
      <div className="overflow-hidden rounded-[8px] border border-border/60">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="bg-muted/30">
              {columns.map((c) => (
                <th
                  className={cn(
                    "border-border/60 border-b px-3 py-2 text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground",
                    alignClass(c.align)
                  )}
                  key={c.key}
                >
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr
                className={cn(
                  "border-border/40 border-b last:border-b-0",
                  i % 2 === 1 && "bg-muted/10"
                )}
                key={rowKey(row, columns[0]?.key, i)}
              >
                {columns.map((c) => (
                  <td
                    className={cn(
                      "px-3 py-2 text-foreground tabular-nums",
                      alignClass(c.align ?? defaultAlign(row[c.key]))
                    )}
                    key={c.key}
                  >
                    {row[c.key] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function alignClass(align?: "left" | "right" | "center"): string {
  if (align === "right") {
    return "text-right";
  }
  if (align === "center") {
    return "text-center";
  }
  return "text-left";
}

function rowKey(
  row: Record<string, string | number>,
  primaryKey: string | undefined,
  index: number
): string {
  if (primaryKey && row[primaryKey] !== undefined) {
    return `${String(row[primaryKey])}-${index}`;
  }
  return `row-${index}`;
}

function defaultAlign(v: string | number | undefined): "left" | "right" {
  return typeof v === "number" ? "right" : "left";
}
