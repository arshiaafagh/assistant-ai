/**
 * Daily cleanup cron for the browser-control feature.
 *
 * Runs once a day. Two effects:
 *   1. Soft-delete (`status='archived'`, `trustLevel='deprecated'`) any
 *      AI-discovered BrowserWorkflow rows whose `lastUsedAt` is older than
 *      `config.workflowTtlDays`. Hand-authored workflows are NEVER touched.
 *   2. Hard-delete expired PlatformSession rows (their cookies are unusable).
 *
 * See 15-ttl-and-cleanup.md.
 */

import { and, eq, lt } from "drizzle-orm";
import { config } from "@/lib/browser-control/config";
import { db } from "@/lib/db";
import { browserWorkflow, platformSession } from "@/lib/db/schema";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  const expected = process.env.CRON_SECRET
    ? `Bearer ${process.env.CRON_SECRET}`
    : undefined;

  if (expected && authHeader !== expected) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - config.workflowTtlDays);

    const archived = await db
      .update(browserWorkflow)
      .set({
        status: "archived",
        trustLevel: "deprecated",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(browserWorkflow.status, "active"),
          eq(browserWorkflow.source, "ai-discovered"),
          lt(browserWorkflow.lastUsedAt, cutoff)
        )
      )
      .returning({ id: browserWorkflow.id });

    const sessionsCleaned = await db
      .delete(platformSession)
      .where(lt(platformSession.expiresAt, new Date()))
      .returning({ id: platformSession.id });

    return Response.json({
      ok: true,
      archivedWorkflows: archived.length,
      cleanedSessions: sessionsCleaned.length,
      cutoff: cutoff.toISOString(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
