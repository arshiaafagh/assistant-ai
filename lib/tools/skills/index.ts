import "server-only";

import fs from "node:fs/promises";
import path from "node:path";

import type { ToolContext } from "@/lib/tools/types";

const TOOL_SKILLS_ROOT = path.join(process.cwd(), "tool-skills");

export type SelectedToolSkill = {
  id: string;
  name: string;
  reason: string;
  markdown: string;
};

// Selector block declared inside each SKILL.md frontmatter under `applies_to`.
// Skills are self-describing: the resolver in this file is generic and never
// references specific skill ids. To add a new skill, drop a folder into
// tool-skills/<id>/SKILL.md with an `applies_to:` block; no code changes here.
type SkillSelector = {
  // Tools this skill is eligible for (by tool id).
  tools: string[];
  // Tools that should always receive this skill, regardless of goal/output.
  defaultForTools: string[];
  // Output-format hints (matched against the tool's `outputHint`).
  outputFormats: string[];
  // Optional regex matched against `${goal}\n${outputHint}` (case-insensitive).
  matchRegex?: RegExp;
};

type SkillCandidate = {
  id: string;
  name: string;
  description: string;
  markdown: string;
  selector: SkillSelector;
  warnings: string[];
};

type ParsedSkillFrontmatter = {
  name: string;
  description: string;
  selector: SkillSelector;
  warnings: string[];
  body: string;
};

const EMPTY_SELECTOR: SkillSelector = {
  tools: [],
  defaultForTools: [],
  outputFormats: [],
};

function parseSkillMarkdown(
  raw: string,
  skillId: string
): ParsedSkillFrontmatter {
  const trimmed = raw.trimStart();
  const fallback = (body: string): ParsedSkillFrontmatter => ({
    name: skillId,
    description: "",
    selector: EMPTY_SELECTOR,
    warnings: ["No YAML frontmatter found."],
    body,
  });

  if (!trimmed.startsWith("---")) {
    return fallback(trimmed);
  }
  const end = trimmed.indexOf("\n---", 3);
  if (end === -1) {
    return fallback(trimmed);
  }

  const fmBlock = trimmed.slice(3, end).trim();
  const body = trimmed.slice(end + 4).trimStart();

  const name = readScalar(fmBlock, "name") ?? skillId;
  const description = readScalar(fmBlock, "description") ?? "";

  const { selector, warnings } = parseAppliesTo(fmBlock);

  return { name, description, selector, warnings, body };
}

// Read a top-level scalar field (`key: value`) from the YAML frontmatter.
// Strips matching surrounding quotes. Does not handle nested keys.
function readScalar(fm: string, key: string): string | undefined {
  const match = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(fm);
  if (!match) {
    return undefined;
  }
  let value = match[1].trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  return value;
}

// Parse the `applies_to:` block. Tiny subset of YAML — flow-style arrays only.
//
// applies_to:
//   tools: [tool-a, tool-b]
//   default_for_tools: [tool-a]
//   output_formats: [xlsx, csv]
//   match_regex: "\\b(foo|bar)\\b"
//
// Anything missing/malformed degrades gracefully: the skill simply won't match
// anything until its frontmatter is fixed. We collect warnings so misconfigured
// skills are visible in dev logs without crashing the request.
function parseAppliesTo(fm: string): {
  selector: SkillSelector;
  warnings: string[];
} {
  const warnings: string[] = [];
  const blockMatch = /^applies_to:\s*\n((?:[ \t]+.*\n?)+)/m.exec(fm);
  if (!blockMatch) {
    return {
      selector: EMPTY_SELECTOR,
      warnings: [
        "Missing `applies_to:` block; skill will never be auto-selected.",
      ],
    };
  }
  const block = blockMatch[1];

  const tools = readFlowArray(block, "tools") ?? [];
  const defaultForTools = readFlowArray(block, "default_for_tools") ?? [];
  const outputFormats = readFlowArray(block, "output_formats") ?? [];
  const regexRaw = readBlockScalar(block, "match_regex");

  let matchRegex: RegExp | undefined;
  if (regexRaw) {
    try {
      matchRegex = new RegExp(regexRaw, "i");
    } catch (error) {
      warnings.push(
        `Invalid match_regex (${error instanceof Error ? error.message : String(error)}); ignoring.`
      );
    }
  }

  for (const tool of defaultForTools) {
    if (!tools.includes(tool)) {
      warnings.push(
        `default_for_tools entry '${tool}' is not listed under tools; it will still be applied as a default.`
      );
    }
  }

  return {
    selector: {
      tools,
      defaultForTools,
      outputFormats: outputFormats.map((value) => value.toLowerCase()),
      matchRegex,
    },
    warnings,
  };
}

function readFlowArray(block: string, key: string): string[] | undefined {
  const match = new RegExp(`^[ \\t]+${key}:\\s*\\[(.*)\\]\\s*$`, "m").exec(
    block
  );
  if (!match) {
    return undefined;
  }
  return match[1]
    .split(",")
    .map((value) => value.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

function readBlockScalar(block: string, key: string): string | undefined {
  const match = new RegExp(`^[ \\t]+${key}:\\s*(.+)$`, "m").exec(block);
  if (!match) {
    return undefined;
  }
  let value = match[1].trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).replace(/\\\\/g, "\\");
  }
  return value;
}

let warnedSkillIds: Set<string> | null = null;

async function loadSkillCandidates(): Promise<SkillCandidate[]> {
  let dirents: Awaited<ReturnType<typeof fs.readdir>>;
  try {
    dirents = await fs.readdir(TOOL_SKILLS_ROOT, { withFileTypes: true });
  } catch {
    return [];
  }

  const dirNames = dirents
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  const loaded = await Promise.all(
    dirNames.map(async (id) => {
      const skillPath = path.join(TOOL_SKILLS_ROOT, id, "SKILL.md");
      try {
        const raw = await fs.readFile(skillPath, "utf8");
        const parsed = parseSkillMarkdown(raw, id);
        return {
          id,
          name: parsed.name,
          description: parsed.description,
          markdown: parsed.body.trim(),
          selector: parsed.selector,
          warnings: parsed.warnings,
        } satisfies SkillCandidate;
      } catch {
        return null;
      }
    })
  );

  const candidates = loaded.filter(
    (item): item is SkillCandidate => item !== null
  );

  if (warnedSkillIds === null) {
    warnedSkillIds = new Set();
  }
  for (const candidate of candidates) {
    if (candidate.warnings.length > 0 && !warnedSkillIds.has(candidate.id)) {
      warnedSkillIds.add(candidate.id);
      console.warn("[TOOL_SKILLS] frontmatter warnings", {
        skill: candidate.id,
        warnings: candidate.warnings,
      });
    }
  }

  return candidates;
}

function matchesSkill(
  candidate: SkillCandidate,
  toolId: string,
  goal: string,
  outputHint?: string
): { matched: boolean; reason: string } {
  const { selector } = candidate;

  if (selector.defaultForTools.includes(toolId)) {
    return {
      matched: true,
      reason: `Default playbook for ${toolId}.`,
    };
  }

  if (!selector.tools.includes(toolId)) {
    return { matched: false, reason: "" };
  }

  const normalizedHint = outputHint?.toLowerCase();
  if (normalizedHint && selector.outputFormats.includes(normalizedHint)) {
    return {
      matched: true,
      reason: `Output hint '${outputHint}' matches this skill's declared output formats.`,
    };
  }

  if (selector.matchRegex) {
    const blob = `${goal}\n${outputHint ?? ""}`;
    if (selector.matchRegex.test(blob)) {
      return {
        matched: true,
        reason: "Task or output hint matches this skill's keyword rules.",
      };
    }
  }

  return { matched: false, reason: "" };
}

export function formatToolSkillsForPrompt(skills: SelectedToolSkill[]) {
  if (skills.length === 0) {
    return "(none)";
  }
  return skills
    .map(
      (skill) =>
        `### ${skill.name} (${skill.id})\n` +
        `Rationale: ${skill.reason}\n\n${skill.markdown}`
    )
    .join("\n\n---\n\n");
}

export async function resolveToolSkills({
  context: _context,
  goal,
  outputHint,
  toolId,
}: {
  context: ToolContext;
  goal: string;
  outputHint?: string;
  toolId: string;
}): Promise<SelectedToolSkill[]> {
  const candidates = await loadSkillCandidates();
  if (candidates.length === 0) {
    return [];
  }

  const selected: SelectedToolSkill[] = [];
  for (const candidate of candidates) {
    const { matched, reason } = matchesSkill(
      candidate,
      toolId,
      goal,
      outputHint
    );
    if (matched) {
      selected.push({
        id: candidate.id,
        name: candidate.name,
        reason,
        markdown: candidate.markdown,
      });
    }
  }
  return selected;
}
