import type { SkillCategory, SkillTier } from "./types";

// Client-safe metadata about every skill. This file is intentionally free
// of any server-only imports (Mastra, async_hooks, AI SDK execute fns) so
// that React components in the chat UI can pull skill metadata without
// pulling the full execution graph into the client bundle.
//
// Keep this in sync with lib/skills/registry.ts.

export type SkillManifestEntry = {
  id: string;
  name: string;
  category: SkillCategory;
  tier: SkillTier;
};

export const skillManifest: SkillManifestEntry[] = [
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
    id: "code-execution",
    name: "Code execution",
    category: "automation",
    tier: "hand-authored",
  },
];

export const skillManifestById: Record<string, SkillManifestEntry> =
  Object.fromEntries(skillManifest.map((s) => [s.id, s]));

export const skillManifestIds = new Set(skillManifest.map((s) => s.id));

export function isSkillId(name: string): boolean {
  return skillManifestIds.has(name);
}
