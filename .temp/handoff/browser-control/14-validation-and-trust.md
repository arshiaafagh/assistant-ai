# 14 — Validation and Trust

Workflows learned by Tier 3 are saved globally and benefit every user. A bad workflow harms many people. This module is the protection: a saved workflow is treated as provisional until usage proves it works.

The strategy is **A + C combined** (per the product decision):

- **A** — AI self-validation: a validator agent confirms the goal was achieved before saving. Accuracy guard.
- **C** — Hybrid trust system: the saved workflow starts as `unverified`. After enough successful runs by enough distinct users, it gets promoted to `verified`. Real-world usage promotes it.

This document specifies both halves.

---

## Trust levels

```
unverified → verified
     │
     └────► deprecated
```

| Level | Meaning | Behavior |
|---|---|---|
| `unverified` | Just discovered or self-healed; AI says it works but no second confirmation | Eligible for Tier 2 selection. Each successful run by a distinct user counts toward promotion. |
| `verified` | Usage-proven: ≥ N distinct users have run it successfully | Eligible for Tier 2. Highest priority in matcher tiebreaks. |
| `deprecated` | Soft-deleted (TTL or repeated failures) | Excluded from Tier 2 selection. Not deleted from the DB; preserved for analytics. |

---

## Validator agent (the "A" in A+C)

After Tier 3 completes (orchestrator calls `complete`), the validator runs before save.

### Inputs

- `userGoal`: the original directive ("upload listing to MLS").
- `finalUrl`: where the browser ended up.
- `pageSnapshot`: a structured summary of the final page (see [06-tier-3-discovery.md](./06-tier-3-discovery.md) for the schema).
- `recordedSummary`: what the orchestrator agent reported in `complete(summary)`.

### Output

```ts
{ valid: boolean; confidence: 0..1; reason: string }
```

### Decision

- `valid && confidence >= config.validationThreshold` (default 0.8) → save the workflow as `unverified`.
- otherwise → do not save. Run is recorded as `outcome: "validation-failed"`. User is told the task was attempted but not confirmed.

### Why a separate agent

The orchestrator and the validator have different incentives:

- The orchestrator is **biased to complete** — it wants to call `complete()` to finish the task.
- The validator is **biased to be correct** — its sole job is "did the goal happen?"

Splitting them prevents motivated reasoning. The validator does not see the agent's reasoning chain; it only sees the goal and the page state. This makes the validator a true second-opinion check.

### Validator prompt

```
ROLE: You are validating whether a browser automation task achieved its goal.
You see only the user's original request and the final state of the browser.
You do not see what the automation agent did or said.

USER GOAL: ${userGoal}

FINAL BROWSER STATE:
- URL: ${finalUrl}
- Page title: ${pageSnapshot.pageTitle}
- Visible heading: ${pageSnapshot.visibleHeading ?? "(none)"}
- Success indicators: ${pageSnapshot.successIndicators.join(", ") || "(none)"}
- Error indicators: ${pageSnapshot.errorIndicators.join(", ") || "(none)"}
- Key values on page: ${JSON.stringify(pageSnapshot.keyValues, null, 2)}

Did the user's goal succeed?

Return strict JSON:
{
  "valid": true | false,
  "confidence": 0.0 to 1.0,
  "reason": "one short sentence explaining your decision"
}
```

### Page snapshot extraction

The snapshot is captured by Stagehand's `page.extract` with this schema:

```ts
const PageSnapshotSchema = z.object({
  pageTitle: z.string(),
  visibleHeading: z.string().nullable(),
  successIndicators: z.array(z.string()).max(8),
  errorIndicators: z.array(z.string()).max(8),
  keyValues: z.record(z.string(), z.string()),
});
```

`extract` is called with the instruction:

> "Summarize the current page state. Extract: page title, the most visible heading, any success indicators (confirmation IDs, success messages), any error indicators (red text, error banners), and key labeled values like dates, IDs, status."

This call costs one LLM invocation but is bounded (a single `extract` call, no agent loop). It runs only after the orchestrator calls `complete`, so it doesn't add latency to failed runs.

---

## Trust promotion (the "C" in A+C)

`unverified` → `verified` happens automatically as the workflow accumulates successful runs.

### Promotion criteria

- At least `config.trustPromotionDistinctUsers` (default 2) distinct users have run the workflow successfully (Tier 2 outcome `success`).
- The workflow's `failureCount / runCount` is below `config.deprecationFailureRatio` (default 0.4).

The check happens after every successful run.

### Promotion query

```ts
// lib/browser-control/persistence/trust.ts

export async function maybePromoteTrust(workflowId: string) {
  const workflow = await db.query.browserWorkflow.findFirst({
    where: eq(browserWorkflow.id, workflowId),
  });
  if (!workflow || workflow.trustLevel !== "unverified") return;

  // Count distinct users with at least one successful Tier 2 run.
  const result = await db
    .select({
      distinctUsers: sql<number>`count(distinct ${workflowRun.userId})`.as("distinctUsers"),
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
    const failureRatio = workflow.runCount > 0 ? workflow.failureCount / workflow.runCount : 0;
    if (failureRatio < config.deprecationFailureRatio) {
      await db
        .update(browserWorkflow)
        .set({ trustLevel: "verified", updatedAt: new Date() })
        .where(eq(browserWorkflow.id, workflowId));
    }
  }
}
```

This is called at the end of every successful run (after `runCount` and `successCount` are updated). It's cheap (one indexed query) and idempotent.

### Why distinct users, not run count

A single user could run a workflow 100 times with the same data. That doesn't prove the workflow is robust. Distinct users → distinct inputs → meaningful confirmation that the workflow generalizes.

---

## Deprecation

`active` → `deprecated` (`status: "archived"`) happens in two cases:

### 1. TTL expiration (cron-driven)

Handled in [15-ttl-and-cleanup.md](./15-ttl-and-cleanup.md). A workflow not used for 30 days is soft-deleted.

### 2. Failure ratio breach

Triggered by the same `maybePromoteTrust` check after a failed run:

```ts
export async function maybeDeprecate(workflowId: string) {
  const workflow = await db.query.browserWorkflow.findFirst({
    where: eq(browserWorkflow.id, workflowId),
  });
  if (!workflow || workflow.status !== "active") return;
  if (workflow.runCount < 5) return;       // need a minimum sample size

  const failureRatio = workflow.failureCount / workflow.runCount;
  if (failureRatio >= config.deprecationFailureRatio) {
    await db
      .update(browserWorkflow)
      .set({ status: "archived", trustLevel: "deprecated", updatedAt: new Date() })
      .where(eq(browserWorkflow.id, workflowId));
  }
}
```

A workflow with ≥ 5 runs and ≥ 40% failure rate is deprecated. Future Tier 2 lookups won't return it; the next request that domain triggers Tier 3 to relearn.

---

## Updating run counts

After every run, the orchestrator updates the workflow row:

```ts
// On success:
await db
  .update(browserWorkflow)
  .set({
    runCount: sql`${browserWorkflow.runCount} + 1`,
    successCount: sql`${browserWorkflow.successCount} + 1`,
    lastUsedAt: new Date(),
  })
  .where(eq(browserWorkflow.id, workflowId));

await maybePromoteTrust(workflowId);

// On failure (after self-heal also fails):
await db
  .update(browserWorkflow)
  .set({
    runCount: sql`${browserWorkflow.runCount} + 1`,
    failureCount: sql`${browserWorkflow.failureCount} + 1`,
  })
  .where(eq(browserWorkflow.id, workflowId));

await maybeDeprecate(workflowId);

// On self-heal (Tier 2 failed but recovery succeeded):
// The new version row starts at runCount=0 etc. The old version is archived.
// No counter update on the new row; the next replay run will start counters.
```

---

## Trust level effects on routing

The Tier 2 router uses trust level as a tiebreaker, not a filter. All `active` workflows (regardless of trust) are eligible. Among matches:

1. Highest intent score wins (above threshold).
2. If two scores within `0.02`: prefer `verified` over `unverified`.
3. If still tied: prefer the one with higher `runCount`.

Unverified workflows are NOT excluded from selection — that would prevent the trust system from ever promoting them. They're simply ranked below verified equivalents.

---

## What the user sees

Trust levels are **not exposed** in the UI. The user sees:

- `◎ Workflow saved for next time.` — emitted on first save (regardless of trust level).
- `◎ Workflow updated.` — emitted on self-heal save.

There is no "verified workflow" badge or "unverified" warning. The whole trust system is internal accuracy plumbing.

---

## Failure tracking analytics (out-of-scope for v1, but design now)

In v1, the system tracks `runCount`, `successCount`, `failureCount`. Future analytics could surface:

- Top failing workflows (high `failureCount / runCount`).
- Most-promoted-and-then-deprecated workflows (sign of brittle target).
- Time-to-promotion distribution.

Leave the data shape forward-compatible. Don't add an analytics module in v1.

---

## Edge case: self-healed version inheriting trust

When a self-heal creates `versionNumber = 2`, the new row starts at `unverified`. The old row at `versionNumber = 1` is archived. This means after a self-heal:

- The next run by anyone hits the new version (now active).
- The new version goes through its own promotion path.
- If the same domain change happens to many workflows in the same week, you may see a wave of self-heals. This is fine — the trust system's promotion threshold is low enough (2 distinct users) to recover quickly.

---

## Edge case: validator false-negatives

The validator might say "valid: false" when the goal actually completed. This means a successful run produces no saved workflow.

Mitigation: track `validation-failed` outcome counts. If a domain has many `validation-failed` runs but the user-side outcome is consistently positive (no complaints, no re-runs), it's a sign the validator is too strict for that domain.

This is a tuning problem, not a structural one. v1 sets `validationThreshold = 0.8`; lower it (via env var, no code change) if the false-negative rate is high.

---

## Edge case: validator false-positives

The validator might say "valid: true" when the goal actually failed. This is more dangerous because it saves a bad workflow.

Mitigation: the trust system catches this. A bad workflow saved as `unverified` will accumulate failures (Tier 2 replays fail, self-heal triggers, fails again) and be deprecated quickly.

The first user who hits the bad workflow may have a poor experience, but the system corrects itself within a small number of runs.

---

## Implementer checklist for this module

- [ ] `lib/browser-control/discovery/validator.ts` exports `validate(...)`.
- [ ] `lib/browser-control/persistence/trust.ts` exports `maybePromoteTrust` and `maybeDeprecate`.
- [ ] These are called at the top-level `runWebAutomation` finally block, on every successful and failed run.
- [ ] `WorkflowRun.outcome = "validation-failed"` distinguished from `outcome: "failed"`.
- [ ] `validationThreshold`, `trustPromotionDistinctUsers`, and `deprecationFailureRatio` come from `config.ts` — no inline constants.
- [ ] Self-healed workflows reset `trustLevel` to `unverified` and counters to 0.
- [ ] Trust level is NOT exposed in any user-facing string.
