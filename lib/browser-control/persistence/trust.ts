/**
 * Trust lifecycle management for BrowserWorkflows.
 *
 * Implements the A+C hybrid trust system from 14-validation-and-trust.md:
 * - maybePromoteTrust: unverified → verified after N distinct successful users.
 * - maybeDeprecate:   active → archived when failure ratio exceeds threshold.
 *
 * Both functions are called by the orchestrator after every run. They are
 * idempotent and cheap (single indexed query each).
 */

import { and, eq, sql } from "drizzle-orm";
import { config } from "@/lib/browser-control/config";
import { db } from "@/lib/db";
import { browserWorkflow, workflowRun } from "@/lib/db/schema";

/**
 * Promotes a workflow from "unverified" to "verified" when enough distinct
 * users have run it successfully via Tier 2.
 */
export async function maybePromoteTrust(workflowId: string): Promise<void> {
  const workflow = await db.query.browserWorkflow.findFirst({
    where: eq(browserWorkflow.id, workflowId),
  });
  if (!workflow || workflow.trustLevel !== "unverified") {
    return;
  }

  const result = await db
    .select({
      distinctUsers: sql<number>`count(distinct ${workflowRun.userId})`.as(
        "distinctUsers"
      ),
    })
    .from(workflowRun)
    .where(
      and(
        eq(workflowRun.workflowId, workflowId),
        eq(workflowRun.outcome, "success"),
        eq(workflowRun.tier, "2")
      )
    );

  const distinct = result[0]?.distinctUsers ?? 0;
  if (distinct >= config.trustPromotionDistinctUsers) {
    const failureRatio =
      workflow.runCount > 0 ? workflow.failureCount / workflow.runCount : 0;
    if (failureRatio < config.deprecationFailureRatio) {
      await db
        .update(browserWorkflow)
        .set({ trustLevel: "verified", updatedAt: new Date() })
        .where(eq(browserWorkflow.id, workflowId));
    }
  }
}

/**
 * Deprecates (archives) a workflow when its failure ratio exceeds the threshold
 * and a minimum sample size of runs has been collected.
 */
export async function maybeDeprecate(workflowId: string): Promise<void> {
  const workflow = await db.query.browserWorkflow.findFirst({
    where: eq(browserWorkflow.id, workflowId),
  });
  if (!workflow || workflow.status !== "active") {
    return;
  }
  if (workflow.runCount < 5) {
    return;
  }

  const failureRatio = workflow.failureCount / workflow.runCount;
  if (failureRatio >= config.deprecationFailureRatio) {
    await db
      .update(browserWorkflow)
      .set({
        status: "archived",
        trustLevel: "deprecated",
        updatedAt: new Date(),
      })
      .where(eq(browserWorkflow.id, workflowId));
  }
}
