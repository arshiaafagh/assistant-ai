/**
 * Tier 2 workflow matching.
 *
 * Two-stage process per 03-tier-routing.md:
 * 1. Domain shortlist — cheap DB query.
 * 2. Intent scoring — single batched LLM call against all candidates.
 *
 * SCOPE_EXTENSION_POINT is marked at the query so future per-user/industry
 * scoping is easy to locate. See 02-database-schema.md.
 */

import { and, desc, eq, inArray } from "drizzle-orm";
import { config } from "@/lib/browser-control/config";
import { db } from "@/lib/db";
import type { BrowserWorkflow } from "@/lib/db/schema";
import { browserWorkflow } from "@/lib/db/schema";
import type { ToolContext } from "@/lib/tools/types";

/**
 * Returns the best-matching active workflow for a given domain + intent,
 * or null if no candidate clears the match threshold.
 */
export async function findMatchingWorkflow(args: {
  targetDomain: string;
  intentSentence: string;
  ctx: ToolContext;
}): Promise<BrowserWorkflow | null> {
  const { targetDomain, intentSentence, ctx } = args;

  // Stage 3a — domain shortlist (cheap).
  const candidates = await db.query.browserWorkflow.findMany({
    where: and(
      eq(browserWorkflow.targetDomain, targetDomain),
      eq(browserWorkflow.status, "active"),
      // SCOPE_EXTENSION_POINT: when scoping is enabled, expand this array and
      // post-filter candidates by ctx.session.user metadata. See 02-database-schema.md.
      inArray(browserWorkflow.scope, ["global"])
    ),
    orderBy: [desc(browserWorkflow.runCount), desc(browserWorkflow.lastUsedAt)],
    limit: 10,
  });

  if (candidates.length === 0) {
    return null;
  }

  // Stage 3b — intent scoring (single batched LLM call).
  let scores: { id: string; score: number }[];
  try {
    const scoringResult = await ctx.generateTextWithModelRouter({
      task: {
        taskType: "browser-workflow-matching",
        goal: intentSentence,
        preferredQualities: ["routing", "classification"],
        constraints: ["return JSON array of {id, score}", "no preamble"],
      },
      prompt: `User intent: "${intentSentence}"

Candidate workflows for domain "${targetDomain}":
${candidates
  .map((c) => `- id: ${c.id}\n  description: ${c.intentDescription}`)
  .join("\n")}

For each candidate, return a score 0.0–1.0 indicating how well it matches
the user's intent. 1.0 = identical task, 0.0 = unrelated.

Return JSON: [{"id": "...", "score": 0.0}]

JSON only. No markdown.`,
      temperature: 0,
    });

    scores = JSON.parse(scoringResult.text) as { id: string; score: number }[];
  } catch {
    // Malformed scoring response — fall through to Tier 3.
    return null;
  }

  // Stage 3c — pick the winner.
  const sorted = [...scores].sort((a, b) => b.score - a.score);
  const best = sorted[0];

  if (!best || best.score < config.tier2MatchThreshold) {
    return null;
  }

  // Tiebreaker: if scores within 0.02, prefer verified then higher runCount.
  const TIEBREAK_DELTA = 0.02;
  const tied = sorted.filter((s) => best.score - s.score <= TIEBREAK_DELTA);
  let winnerId = best.id;

  if (tied.length > 1) {
    const tiedCandidates = candidates.filter((c) =>
      tied.some((t) => t.id === c.id)
    );
    const verified = tiedCandidates.find((c) => c.trustLevel === "verified");
    if (verified) {
      winnerId = verified.id;
    } else {
      const sorted2 = [...tiedCandidates].sort(
        (a, b) => b.runCount - a.runCount
      );
      if (sorted2[0]) {
        winnerId = sorted2[0].id;
      }
    }
  }

  return candidates.find((c) => c.id === winnerId) ?? null;
}
