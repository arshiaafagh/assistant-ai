/**
 * Post-Tier-3 validator agent.
 *
 * Separate from the orchestrator to avoid motivated reasoning — the
 * orchestrator is biased to complete, the validator is biased to be correct.
 * The validator sees only the original goal and the final browser state.
 *
 * See 14-validation-and-trust.md for the full strategy.
 */

import type { V3 } from "@browserbasehq/stagehand";
import { z } from "zod";
import type { ToolContext } from "@/lib/tools/types";

const PageSnapshotSchema = z.object({
  pageTitle: z.string(),
  visibleHeading: z.string().nullable(),
  successIndicators: z.array(z.string()).max(8),
  errorIndicators: z.array(z.string()).max(8),
  keyValues: z.record(z.string(), z.string()),
});

export type PageSnapshot = z.infer<typeof PageSnapshotSchema>;

export type ValidationResult = {
  valid: boolean;
  confidence: number;
  reason: string;
};

/**
 * Captures a structured snapshot of the final browser page.
 * Called BEFORE stagehand.close() in the discovery flow.
 */
export async function capturePageSnapshot(
  stagehand: V3
): Promise<PageSnapshot> {
  try {
    const raw = await stagehand.extract(
      "Summarize the current page state. Extract: page title, the most visible heading, any success indicators (confirmation IDs, success messages, green checkmarks), any error indicators (red text, error banners, warnings), and key labeled values like dates, IDs, status."
    );

    const candidate = PageSnapshotSchema.safeParse(raw);
    if (candidate.success) {
      return candidate.data;
    }

    const rawObj = raw as Record<string, unknown>;
    return {
      pageTitle:
        typeof rawObj.pageTitle === "string" ? rawObj.pageTitle : "Unknown",
      visibleHeading:
        typeof rawObj.visibleHeading === "string"
          ? rawObj.visibleHeading
          : null,
      successIndicators: Array.isArray(rawObj.successIndicators)
        ? (rawObj.successIndicators as string[]).slice(0, 8)
        : [],
      errorIndicators: Array.isArray(rawObj.errorIndicators)
        ? (rawObj.errorIndicators as string[]).slice(0, 8)
        : [],
      keyValues: {},
    };
  } catch {
    return {
      pageTitle: "Unknown",
      visibleHeading: null,
      successIndicators: [],
      errorIndicators: [],
      keyValues: {},
    };
  }
}

/**
 * Validates whether the workflow goal was achieved by inspecting the final
 * browser state, the navigation trail, and the agent's reported result.
 *
 * The validator is independent from the orchestrator (different prompt, no
 * tool access) but is given the agent's reported summary and the URLs visited
 * so it can reason about goals that involve navigation (e.g. "open the linked
 * article") where the final URL legitimately differs from any URL named in
 * the user's goal.
 */
export async function validate(args: {
  userGoal: string;
  finalUrl: string;
  pageSnapshot: PageSnapshot;
  recordedSummary: string;
  navigationChain: string[];
  ctx: ToolContext;
}): Promise<ValidationResult> {
  const {
    userGoal,
    finalUrl,
    pageSnapshot,
    recordedSummary,
    navigationChain,
    ctx,
  } = args;

  const navTrail =
    navigationChain.length > 0
      ? navigationChain.map((url, i) => `  ${i + 1}. ${url}`).join("\n")
      : "  (no recorded navigations)";

  const result = await ctx.generateTextWithModelRouter({
    task: {
      taskType: "browser-workflow-validation",
      goal: userGoal,
      preferredQualities: ["routing", "classification", "general reasoning"],
      constraints: [
        "return strict JSON",
        "no preamble",
        "be conservative: prefer valid=false only when evidence of failure is concrete",
      ],
    },
    prompt: `ROLE: You are validating whether a browser automation task achieved its goal.

You are given:
1. The user's original goal.
2. The agent's own reported result.
3. The chain of URLs visited during the run.
4. A snapshot of the final browser page.

Your job is to judge whether the goal was actually achieved.

USER GOAL:
${userGoal}

AGENT REPORTED RESULT:
${recordedSummary || "(none)"}

NAVIGATION CHAIN (in order):
${navTrail}

FINAL BROWSER STATE:
- URL: ${finalUrl}
- Page title: ${pageSnapshot.pageTitle}
- Visible heading: ${pageSnapshot.visibleHeading ?? "(none)"}
- Success indicators: ${pageSnapshot.successIndicators.join(", ") || "(none)"}
- Error indicators: ${pageSnapshot.errorIndicators.join(", ") || "(none)"}
- Key values on page: ${JSON.stringify(pageSnapshot.keyValues, null, 2)}

JUDGEMENT RULES:
- The final URL may legitimately differ from any URL named in the user's goal.
  Goals like "open the linked article", "click through", "view the source",
  or "visit the result" are EXPECTED to end on a different domain than the
  starting site. Do not mark these invalid just because the final URL doesn't
  match the goal text.
- If the user goal was an extraction or read-only task ("find", "get", "report",
  "confirm", "extract"), the agent's reported result is the primary evidence.
  Trust it unless the final page state directly contradicts it (e.g. error
  banner, blocked page, login wall).
- If the user goal was an action ("submit", "upload", "send", "create",
  "purchase"), require concrete evidence on the final page (success indicator,
  confirmation ID, or a destination consistent with completion). Reported
  success without page evidence is ambiguous → valid=false with low confidence.
- If the page shows error indicators OR the navigation never reached anything
  related to the goal, mark valid=false.

Return strict JSON:
{
  "valid": true | false,
  "confidence": 0.0 to 1.0,
  "reason": "one short sentence explaining your decision"
}

JSON only. No markdown.`,
    temperature: 0,
  });

  try {
    const parsed = JSON.parse(result.text) as {
      valid: boolean;
      confidence: number;
      reason: string;
    };
    return {
      valid: Boolean(parsed.valid),
      confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0,
      reason: String(parsed.reason ?? ""),
    };
  } catch {
    return {
      valid: false,
      confidence: 0,
      reason: "Validator response was not parseable.",
    };
  }
}
