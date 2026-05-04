# 15 — TTL and Cleanup

Workflows that aren't being used should not stick around forever. The cleanup cron soft-deletes workflows unused for 30 days. Heavy-use workflows persist indefinitely (every successful run resets `lastUsedAt`).

This document specifies the cron job, the soft-delete semantics, and the forward-compatible scope structure that will support per-user / per-industry / per-region scoping in future phases.

---

## The TTL rule

A `BrowserWorkflow` row is soft-deleted when:

- `status = "active"`, AND
- `lastUsedAt < NOW() - INTERVAL '${config.workflowTtlDays} days'` (default 30 days), AND
- `source = "ai-discovered"` (hand-authored workflows are NEVER auto-deleted).

Soft-delete sets `status = "archived"` and `trustLevel = "deprecated"`. The row is preserved for analytics — only its routability changes.

Hand-authored workflows that need to be retired are removed by editing `lib/browser-control/hand-authored/registry.ts`. The cron does not touch them.

---

## When `lastUsedAt` updates

```
- Successful Tier 1 run → set lastUsedAt = now (also runCount++).
- Successful Tier 2 run → set lastUsedAt = now.
- Successful Tier 3 run that produces a new workflow → defaultNow() on insert.
- Failed Tier 2 run that triggers a successful self-heal → the NEW (versioned) workflow has lastUsedAt = now. The old version is archived directly (not via TTL).
- Validation-failed Tier 3 run → no row created.
- Aborted runs → no impact on lastUsedAt.
```

The update is one line in the orchestrator's success path. See [14-validation-and-trust.md](./14-validation-and-trust.md) for the full update query.

---

## The cron route

Follow the existing pattern in `app/api/cron/code-execution-retention/route.ts`. Add a new route:

```
app/api/cron/browser-workflow-cleanup/route.ts
```

```ts
// app/api/cron/browser-workflow-cleanup/route.ts

import { sql, and, eq, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import { browserWorkflow, platformSession } from "@/lib/db/schema";
import { config } from "@/lib/browser-control/config";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // Authorization: Vercel Cron sends a header with the project's CRON_SECRET.
  const authHeader = request.headers.get("authorization");
  if (!authHeader || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - config.workflowTtlDays);

  const archived = await db
    .update(browserWorkflow)
    .set({ status: "archived", trustLevel: "deprecated", updatedAt: new Date() })
    .where(
      and(
        eq(browserWorkflow.status, "active"),
        eq(browserWorkflow.source, "ai-discovered"),
        lt(browserWorkflow.lastUsedAt, cutoff)
      )
    )
    .returning({ id: browserWorkflow.id });

  // Bonus: also clean expired sessions while we're here.
  const sessionsCleaned = await db
    .delete(platformSession)
    .where(lt(platformSession.expiresAt, new Date()))
    .returning({ id: platformSession.id });

  return Response.json({
    archivedWorkflows: archived.length,
    cleanedSessions: sessionsCleaned.length,
    cutoff: cutoff.toISOString(),
  });
}
```

### Cron schedule

Once daily, off-peak. Add to `vercel.json` (or `vercel.ts` if migrating):

```jsonc
{
  "crons": [
    {
      "path": "/api/cron/browser-workflow-cleanup",
      "schedule": "0 4 * * *"
    }
  ]
}
```

`0 4 * * *` = 4:00 UTC daily. Consult the team's timezone preference if relevant.

> **Note:** the project already uses cron — see `app/api/cron/code-execution-retention/route.ts` for the existing pattern. Mirror its auth, response shape, and `force-dynamic` config exactly.

---

## Why soft-delete, not hard-delete

- **Auditability.** A user can ask "what tried to run X last month?" — the workflow id and its run history are still queryable.
- **Reversibility.** If a workflow is wrongly archived (rare but possible — e.g., a holiday gap in usage), it can be unarchived by setting `status = "active"`. Hard-deletion would lose this option.
- **Storage cost is negligible.** Workflows are small JSON blobs. Storing a few thousand archived ones is free at our scale.

A future hard-delete pass — say, after another 90 days in `archived` state — could be added if storage ever matters. Out of scope for v1.

---

## Sessions cleanup

`PlatformSession` rows have an `expiresAt` column (see [02-database-schema.md](./02-database-schema.md)). The cleanup cron deletes expired rows in the same job.

This is hard-delete (not soft-delete) because expired sessions are useless and contain encrypted (but technically PII-adjacent) data. Removing them sooner reduces blast radius if the encryption key were ever compromised.

---

## Future scoping (forward-compatible structure)

The product direction is to eventually scope workflows by:

- **User**: a workflow created by user A is only available to user A.
- **Industry**: workflows for "real estate" only available to users tagged "real estate".
- **Region**: workflows for "Toronto" only available to users in Toronto.
- **Industry + Region**: combined scoping.

The schema is designed for this — see `BrowserWorkflow.scope` and `BrowserWorkflow.scopeData` columns in [02-database-schema.md](./02-database-schema.md).

### v1 behavior

- All workflows save with `scope = "global"`, `scopeData = {}`.
- The router queries with `inArray(scope, ["global"])`.

### Future activation (post-v1)

When user industry/region tagging is implemented:

1. Add new columns to `User`: `industry`, `region`, `country`.
2. Change Tier 3 save logic to set `scope` and `scopeData` based on the creating user's tags. Possible policies:
   - "always save global" (current v1 behavior — explicit opt-out path)
   - "save industry" (saves with `scope = "industry"`, `scopeData = { industry: "real-estate" }`)
   - "save private" (saves with `scope = "user"`, `scopeData = { userId }`)
3. Change router Stage 3a to expand the scope filter and post-filter candidates.

The router's query has a clearly-marked `// SCOPE_EXTENSION_POINT` comment (see [03-tier-routing.md](./03-tier-routing.md)). When future scoping ships, replace the `inArray(scope, ["global"])` with the broader query and add the post-filter logic in TypeScript.

The TTL cron does NOT need changes when scoping ships — it uses `lastUsedAt` and `source`, which apply equally to scoped workflows.

---

## What gets archived in self-heal

Self-heals immediately archive the prior version (no TTL wait):

```ts
// During self-heal save (see 13-failure-recovery.md):
await db
  .update(browserWorkflow)
  .set({ status: "archived" })
  .where(eq(browserWorkflow.id, args.original.id));
```

This is intentional. The new version supersedes the old immediately. The old version is preserved for the run-history audit trail but is never selected by the matcher again.

---

## Resurrection: can an archived workflow come back?

If an archived workflow becomes useful again (a user runs the same task), the Tier 3 path produces a fresh workflow with a new id. The archived workflow is not resurrected automatically.

Pros: simpler logic, no re-validation of stale workflows.
Cons: a new workflow id means trust resets to `unverified`.

This is the right tradeoff for v1. We could add deduplication later.

---

## Hand-authored workflows are forever

The cron's `eq(source, "ai-discovered")` filter ensures hand-authored workflows survive. These are file-defined and don't even rely on DB persistence for their step lists — they're authored and live in code. The DB row exists only for analytics/run-counts.

If a hand-authored workflow needs retirement, the engineer:

1. Removes the entry from `lib/browser-control/hand-authored/registry.ts`.
2. Optionally archives the DB row manually for cleanliness.

The cron does NOT auto-archive hand-authored DB rows even if they go unused — those rows are valuable analytics data tied to a code-managed asset.

---

## Implementer checklist

- [ ] `app/api/cron/browser-workflow-cleanup/route.ts` created using the existing cron pattern.
- [ ] Auth via `CRON_SECRET` env var, matching existing routes.
- [ ] Soft-delete (not hard-delete) for workflows.
- [ ] Hard-delete for expired `PlatformSession` rows.
- [ ] `vercel.json` cron entry added.
- [ ] `eq(source, "ai-discovered")` filter prevents hand-authored deletion.
- [ ] `lastUsedAt` updates on every successful run (Tier 1, Tier 2, Tier 3-save).
- [ ] Router has `// SCOPE_EXTENSION_POINT` comment.
- [ ] Schema includes `scope` and `scopeData` columns even though v1 only uses `"global"`.
