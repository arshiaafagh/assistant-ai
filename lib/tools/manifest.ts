import type { ToolCategory, ToolTier } from "./types";

// Client-safe metadata about every tool. This file is intentionally free
// of any server-only imports (Mastra, async_hooks, AI SDK execute fns) so
// that React components in the chat UI can pull tool metadata without
// pulling the full execution graph into the client bundle.
//
// Keep this in sync with lib/tools/registry.ts.

export type ToolManifestEntry = {
  id: string;
  name: string;
  category: ToolCategory;
  tier: ToolTier;
};

export const toolManifest: ToolManifestEntry[] = [
  {
    id: "summarize",
    name: "Summarize",
    category: "writing",
    tier: "hand-authored",
  },
  {
    id: "research",
    name: "Research",
    category: "research",
    tier: "hand-authored",
  },
  {
    id: "spreadsheet-analysis",
    name: "Spreadsheet analysis",
    category: "data",
    tier: "hand-authored",
  },
  {
    id: "code-execution",
    name: "Linux execution",
    category: "automation",
    tier: "hand-authored",
  },
  {
    id: "render-canvas",
    name: "Inline canvas",
    category: "data",
    tier: "hand-authored",
  },
  {
    id: "web-automation",
    name: "Web automation",
    category: "automation",
    tier: "browser-use",
  },
];

export const toolManifestById: Record<string, ToolManifestEntry> =
  Object.fromEntries(toolManifest.map((t) => [t.id, t]));

export const toolManifestIds = new Set(toolManifest.map((t) => t.id));

export function isRegisteredToolId(name: string): boolean {
  return toolManifestIds.has(name);
}
