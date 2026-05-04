/**
 * Phase 7 — daily run quota checks.
 *
 * Two quotas are enforced per user per UTC day:
 * - `maxRunsPerUserPerDay` — total runs of any tier
 * - `maxTier3PerUserPerDay` — Tier 3 runs (most expensive)
 *
 * `checkDailyQuota` is called at the entrypoint before routing.
 * `assertTier3Quota` is called after the router resolves to Tier 3.
 *
 * Counts include all runs created since UTC midnight, regardless of outcome.
 *
 * See 12-config-and-guardrails.md.
 */

import { and, eq, gte, sql } from "drizzle-orm";
import { config } from "@/lib/browser-control/config";
import { DailyQuotaExceededError } from "@/lib/browser-control/errors";
import { db } from "@/lib/db";
import { workflowRun } from "@/lib/db/schema";

function utcMidnight(): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

export type RunCounts = {
  total: number;
  tier3: number;
};

async function fetchTodayCounts(userId: string): Promise<RunCounts> {
  const since = utcMidnight();
  const rows = await db
    .select({
      total: sql<number>`count(*)::int`.as("total"),
      tier3:
        sql<number>`count(*) filter (where ${workflowRun.tier} = '3')::int`.as(
          "tier3"
        ),
    })
    .from(workflowRun)
    .where(
      and(eq(workflowRun.userId, userId), gte(workflowRun.createdAt, since))
    );

  const row = rows[0];
  return {
    total: Number(row?.total ?? 0),
    tier3: Number(row?.tier3 ?? 0),
  };
}

/**
 * Check the user's total daily quota. Throws DailyQuotaExceededError if
 * the user is at or past the limit.
 *
 * Returns today's counts so callers can pass them into assertTier3Quota
 * without a second query.
 */
export async function checkDailyQuota(userId: string): Promise<RunCounts> {
  const counts = await fetchTodayCounts(userId);
  if (counts.total >= config.maxRunsPerUserPerDay) {
    throw new DailyQuotaExceededError(
      userId,
      "total",
      counts.total,
      config.maxRunsPerUserPerDay
    );
  }
  return counts;
}

/**
 * Check the user's Tier-3-specific quota. Call after routing resolves to
 * Tier 3. Pass the counts from `checkDailyQuota` to avoid re-querying.
 */
export function assertTier3Quota(userId: string, counts: RunCounts): void {
  if (counts.tier3 >= config.maxTier3PerUserPerDay) {
    throw new DailyQuotaExceededError(
      userId,
      "tier3",
      counts.tier3,
      config.maxTier3PerUserPerDay
    );
  }
}
