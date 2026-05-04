/**
 * Tier router — decides which execution tier handles a given request.
 *
 * Phase 6 routing order:
 * 1. Extract (targetDomain, intentSentence) from goal via LLM.
 * 2. Tier 1 — in-memory hand-authored registry lookup. Always wins.
 * 3. Tier 2 — DB shortlist + LLM intent scoring.
 * 4. Tier 3 fallback — AI discovery.
 *
 * See 03-tier-routing.md and 04-tier-1-hand-authored.md.
 */

import { handAuthoredRegistry } from "@/lib/browser-control/hand-authored/registry";
import type { HandAuthoredWorkflow } from "@/lib/browser-control/hand-authored/types";
import { findMatchingWorkflow } from "@/lib/browser-control/persistence/matching";
import {
  AssertionFailedError,
  ReplayTimeoutError,
  SelectorNotFoundError,
} from "@/lib/browser-control/replay/selectors";
import type { BrowserWorkflow } from "@/lib/db/schema";
import type { ToolContext } from "@/lib/tools/types";

export type RoutingDecision =
  | {
      tier: 1;
      workflow: HandAuthoredWorkflow;
      targetDomain: string;
      intentSentence: string;
    }
  | {
      tier: 2;
      workflow: BrowserWorkflow;
      targetDomain: string;
      intentSentence: string;
    }
  | { tier: 3; targetDomain?: string; intentSentence?: string };

type GoalExtraction = {
  targetDomain: string;
  intentSentence: string;
};

/**
 * Extracts structured routing signals from the free-form user goal.
 * Returns null if the extraction is unusable (domain unknown).
 */
async function extractGoalSignals(
  goal: string,
  ctx: ToolContext
): Promise<GoalExtraction | null> {
  const attempt = async (): Promise<GoalExtraction | null> => {
    try {
      const result = await ctx.generateTextWithModelRouter({
        task: {
          taskType: "browser-goal-extraction",
          goal,
          preferredQualities: [
            "routing",
            "classification",
            "general reasoning",
          ],
          constraints: [
            "return strict JSON",
            "no preamble",
            "domain must be a registrable domain (e.g. 'trapmls.com'), not a full URL",
          ],
        },
        prompt: `User goal: "${goal}"

Return JSON: { "targetDomain": string, "intentSentence": string }

- targetDomain: the website the user wants to operate on, as a registrable domain.
  If the user named a brand without a clear domain, use your best inference.
- intentSentence: one sentence describing what action the user wants performed,
  in present tense (e.g. "uploads a property listing with documents").

JSON only. No markdown.`,
        temperature: 0,
      });

      const parsed = JSON.parse(result.text) as GoalExtraction;
      if (!parsed.targetDomain || !parsed.intentSentence) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  };

  // One retry on parse failure per spec.
  return (await attempt()) ?? (await attempt());
}

/**
 * Routes a request to Tier 2 or Tier 3.
 * Never throws — internal errors fall through to Tier 3.
 */
export async function route(args: {
  goal: string;
  userId: string;
  ctx: ToolContext;
}): Promise<RoutingDecision> {
  const { goal, ctx } = args;

  // Step 1 — Extract goal signals.
  const signals = await extractGoalSignals(goal, ctx);
  if (!signals) {
    // Domain unknown — Tier 3 handles ambiguous goals better than the router.
    return { tier: 3 };
  }

  const { targetDomain, intentSentence } = signals;

  // Step 2 — Tier 1 lookup (synchronous, in-memory). Always wins.
  const tier1Match = handAuthoredRegistry.match({
    targetDomain,
    intentSentence,
  });
  if (tier1Match) {
    ctx.emit({
      kind: "log",
      level: "info",
      message: `Tier 1 selected for ${targetDomain} — hand-authored workflow ${tier1Match.id}`,
    });
    return {
      tier: 1,
      workflow: tier1Match,
      targetDomain,
      intentSentence,
    };
  }

  // Step 3 — Tier 2 lookup.
  try {
    const matched = await findMatchingWorkflow({
      targetDomain,
      intentSentence,
      ctx,
    });
    if (matched) {
      ctx.emit({
        kind: "log",
        level: "info",
        message: `Tier 2 selected for ${targetDomain} — matched workflow ${matched.id}`,
      });
      return { tier: 2, workflow: matched, targetDomain, intentSentence };
    }
  } catch {
    // DB timeout or error — treat as "no Tier 2 match".
    ctx.emit({
      kind: "log",
      level: "warn",
      message: `Tier 2 lookup failed for ${targetDomain}, falling back to Tier 3`,
    });
  }

  // Step 4 — Tier 3 fallback.
  ctx.emit({
    kind: "log",
    level: "info",
    message: `Tier 3 selected for ${targetDomain} — no cached workflow found`,
  });
  return { tier: 3, targetDomain, intentSentence };
}

/**
 * Phase 4 — self-heal routing decision.
 *
 * Called from the Tier 2 failure path. Decides whether the failure qualifies
 * for a Tier 3 recovery attempt (preserving the live Browserbase session) or
 * must be reported to the user as a hard failure.
 *
 * Preconditions for self-heal (from 13-failure-recovery.md):
 *   - The error is one of: SelectorNotFoundError, AssertionFailedError,
 *     ReplayTimeoutError.
 *   - The Browserbase session is still alive (caller's responsibility to assert).
 *   - We have not already self-healed in this run (one heal attempt per run —
 *     the caller tracks this via a boolean and passes `alreadyHealed`).
 */
export type SelfHealDecision =
  | { tier: 3; reason: "self-heal" }
  | { tier: "abort"; reason: string };

export function routeSelfHeal(args: {
  workflow: BrowserWorkflow;
  failedStepIndex: number;
  error: Error;
  alreadyHealed: boolean;
  sessionAlive: boolean;
}): Promise<SelfHealDecision> {
  if (args.alreadyHealed) {
    return Promise.resolve({
      tier: "abort" as const,
      reason: "Already self-healed once in this run; not retrying.",
    });
  }
  if (!args.sessionAlive) {
    return Promise.resolve({
      tier: "abort" as const,
      reason: "Browser session is no longer alive.",
    });
  }
  if (!isHealableError(args.error)) {
    return Promise.resolve({
      tier: "abort" as const,
      reason: `Error type "${args.error.name}" is not eligible for self-heal.`,
    });
  }
  return Promise.resolve({ tier: 3 as const, reason: "self-heal" });
}

function isHealableError(err: Error): boolean {
  return (
    err instanceof SelectorNotFoundError ||
    err instanceof AssertionFailedError ||
    err instanceof ReplayTimeoutError
  );
}
