import type { CanvasColorToken } from "@/lib/tools/inline-canvas/spec";

// Maps a semantic color token from the canvas spec to a CSS variable.
// The model never picks raw hex; the renderer owns the palette.
export function resolveColor(
  token: CanvasColorToken | undefined,
  fallbackIndex: number
): string {
  if (token === "accent") {
    return "var(--accent)";
  }
  if (token === "muted") {
    return "var(--muted-foreground)";
  }
  const numeric = token ?? rotate(fallbackIndex);
  return `var(--chart-${numeric})`;
}

function rotate(index: number): "1" | "2" | "3" | "4" | "5" {
  const slot = ((index % 5) + 5) % 5;
  return (slot + 1).toString() as "1" | "2" | "3" | "4" | "5";
}
