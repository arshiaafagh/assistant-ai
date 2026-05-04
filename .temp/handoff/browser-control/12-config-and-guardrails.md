# 12 — Config and Guardrails

This document is the single source of truth for every tunable value in Browser Control. The infrastructure must be **durable for concurrent enterprise users**: one runaway run cannot impact another, every limit is configurable, and defaults are intentionally placeholder-style values that can be raised easily.

All config is centralized in `lib/browser-control/config.ts`. Other modules import from there — they do NOT read `process.env` directly.

---

## Why this structure

- **One file to change.** Tuning a number takes editing one constant or one env var, no cross-module hunting.
- **Type-safe.** Config is exported as a typed object so missing keys break at compile time.
- **Validated on boot.** Required env vars are checked at module load, surfacing missing config immediately rather than at first run.
- **Easy to override per environment.** Vercel env vars override defaults; defaults work in dev without setup beyond Browserbase keys.

---

## `lib/browser-control/config.ts`

```ts
// lib/browser-control/config.ts

const required = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
};

const optional = (name: string, fallback: string): string => process.env[name] ?? fallback;

const intEnv = (name: string, fallback: number): number => {
  const v = process.env[name];
  if (!v) return fallback;
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) throw new Error(`Env var ${name} must be an integer; got ${v}`);
  return n;
};

const floatEnv = (name: string, fallback: number): number => {
  const v = process.env[name];
  if (!v) return fallback;
  const n = parseFloat(v);
  if (Number.isNaN(n)) throw new Error(`Env var ${name} must be a float; got ${v}`);
  return n;
};

export const config = {
  // === Required: Browserbase ===
  browserbaseApiKey: required("BROWSERBASE_API_KEY"),
  browserbaseProjectId: required("BROWSERBASE_PROJECT_ID"),

  // === Required: Vault key ===
  // 32-byte hex (64 chars). Generate: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  credentialEncryptionKey: required("CREDENTIAL_ENCRYPTION_KEY"),

  // === Tier 3 model selection ===
  // Used by Stagehand and the orchestrator agent. Default is conservative.
  tier3ModelName: optional("BROWSER_CONTROL_TIER3_MODEL", "claude-sonnet-4-6"),

  // === Tier 2 matching ===
  // Workflow intent similarity threshold for Tier 2 to win.
  // Below this score, fall through to Tier 3.
  tier2MatchThreshold: floatEnv("BROWSER_CONTROL_TIER2_MATCH_THRESHOLD", 0.85),

  // === Validation threshold ===
  // Tier 3 self-validation confidence required to save a workflow.
  validationThreshold: floatEnv("BROWSER_CONTROL_VALIDATION_THRESHOLD", 0.8),

  // === Per-run guardrails ===
  // Tunable; current values are placeholder for early launch.
  tier3MaxDurationMs: intEnv("BROWSER_CONTROL_TIER3_MAX_DURATION_MS", 8 * 60 * 1000),       // 8 min
  tier2MaxDurationMs: intEnv("BROWSER_CONTROL_TIER2_MAX_DURATION_MS", 8 * 60 * 1000),       // 8 min
  tier3MaxSteps: intEnv("BROWSER_CONTROL_TIER3_MAX_STEPS", 80),
  perStepTimeoutMs: intEnv("BROWSER_CONTROL_STEP_TIMEOUT_MS", 30 * 1000),                   // 30 sec
  maxStepsPerWorkflow: intEnv("BROWSER_CONTROL_MAX_STEPS_PER_WORKFLOW", 200),

  // === Per-user concurrency ===
  // How many simultaneous browser-control runs one user can have.
  maxConcurrentPerUser: intEnv("BROWSER_CONTROL_MAX_CONCURRENT_PER_USER", 1),
  // Daily Tier 3 cap per user.
  maxTier3PerUserPerDay: intEnv("BROWSER_CONTROL_MAX_TIER3_PER_USER_PER_DAY", 20),
  // Daily total runs per user (any tier).
  maxRunsPerUserPerDay: intEnv("BROWSER_CONTROL_MAX_RUNS_PER_USER_PER_DAY", 200),

  // === Workflow TTL ===
  workflowTtlDays: intEnv("BROWSER_CONTROL_WORKFLOW_TTL_DAYS", 30),

  // === Session expiry ===
  // Max session age before forced re-auth, even if cookies say longer.
  sessionMaxAgeDays: intEnv("BROWSER_CONTROL_SESSION_MAX_AGE_DAYS", 14),

  // === Trust promotion threshold ===
  // Number of distinct successful runs before unverified → verified.
  trustPromotionDistinctUsers: intEnv("BROWSER_CONTROL_TRUST_PROMOTION_USERS", 2),
  // Failure ratio threshold for marking a workflow deprecated.
  // failureCount / runCount above this for runCount >= 5 marks deprecated.
  deprecationFailureRatio: floatEnv("BROWSER_CONTROL_DEPRECATION_FAILURE_RATIO", 0.4),

  // === Pool / scaling ===
  // Browserbase plan-dependent. Set high enough for projected concurrency.
  // Hard ceiling enforced at the SDK / Browserbase level — this is a soft
  // application-level guard for backpressure.
  maxGlobalConcurrent: intEnv("BROWSER_CONTROL_MAX_GLOBAL_CONCURRENT", 50),

  // === Anthropic / OpenAI keys ===
  // For Stagehand's own LLM client (separate from Mastra's).
  // Falls back to the project's existing keys if not set explicitly.
  anthropicApiKey: optional("ANTHROPIC_API_KEY", ""),
} as const;

export type BrowserControlConfig = typeof config;
```

---

## Environment variable summary

Add all of these to the project's env file template. Group by purpose for readability.

### Required

| Var | Purpose |
|---|---|
| `BROWSERBASE_API_KEY` | Browserbase SDK auth |
| `BROWSERBASE_PROJECT_ID` | Browserbase project scope |
| `CREDENTIAL_ENCRYPTION_KEY` | 32-byte hex master key for vault |

### Optional (with defaults)

| Var | Default | Purpose |
|---|---|---|
| `BROWSER_CONTROL_TIER3_MODEL` | `claude-sonnet-4-6` | Stagehand + orchestrator model |
| `BROWSER_CONTROL_TIER2_MATCH_THRESHOLD` | `0.85` | Tier 2 match score floor |
| `BROWSER_CONTROL_VALIDATION_THRESHOLD` | `0.8` | Validator confidence floor |
| `BROWSER_CONTROL_TIER3_MAX_DURATION_MS` | `480000` | 8-min Tier 3 cap |
| `BROWSER_CONTROL_TIER2_MAX_DURATION_MS` | `480000` | 8-min Tier 2 cap |
| `BROWSER_CONTROL_TIER3_MAX_STEPS` | `80` | Max Tier 3 actions per run |
| `BROWSER_CONTROL_STEP_TIMEOUT_MS` | `30000` | Per-step timeout |
| `BROWSER_CONTROL_MAX_STEPS_PER_WORKFLOW` | `200` | Saved workflow max length |
| `BROWSER_CONTROL_MAX_CONCURRENT_PER_USER` | `1` | Per-user concurrency |
| `BROWSER_CONTROL_MAX_TIER3_PER_USER_PER_DAY` | `20` | Daily Tier 3 cap per user |
| `BROWSER_CONTROL_MAX_RUNS_PER_USER_PER_DAY` | `200` | Daily total runs per user |
| `BROWSER_CONTROL_WORKFLOW_TTL_DAYS` | `30` | Cleanup cron threshold |
| `BROWSER_CONTROL_SESSION_MAX_AGE_DAYS` | `14` | Session-cookie max age |
| `BROWSER_CONTROL_TRUST_PROMOTION_USERS` | `2` | Distinct users for trust promotion |
| `BROWSER_CONTROL_DEPRECATION_FAILURE_RATIO` | `0.4` | Failure ratio for deprecation |
| `BROWSER_CONTROL_MAX_GLOBAL_CONCURRENT` | `50` | Soft global concurrency cap |

---

## Where each guardrail is enforced

The config values mean nothing without enforcement. This table tracks where each is checked:

| Config value | Enforced in |
|---|---|
| `tier3MaxDurationMs` | `lib/browser-control/orchestration/agent.ts` (loop watchdog) |
| `tier2MaxDurationMs` | `lib/browser-control/replay/engine.ts` (top-level timeout) |
| `tier3MaxSteps` | `lib/browser-control/orchestration/agent.ts` (action counter) |
| `perStepTimeoutMs` | `lib/browser-control/replay/engine.ts` per step |
| `maxStepsPerWorkflow` | `lib/browser-control/discovery/sanitizer.ts` (rejects oversize) |
| `maxConcurrentPerUser` | `lib/browser-control/index.ts` entrypoint (Redis or DB lock) |
| `maxTier3PerUserPerDay` | `lib/browser-control/index.ts` entrypoint (counts WorkflowRun rows) |
| `maxRunsPerUserPerDay` | same |
| `tier2MatchThreshold` | `lib/browser-control/router.ts` |
| `validationThreshold` | `lib/browser-control/discovery/validator.ts` |
| `workflowTtlDays` | `app/api/cron/browser-workflow-cleanup/route.ts` |
| `sessionMaxAgeDays` | `lib/browser-control/sessions/persist.ts` (cap on expiresAt) |
| `trustPromotionDistinctUsers` | `lib/browser-control/persistence/trust.ts` |
| `deprecationFailureRatio` | `lib/browser-control/persistence/trust.ts` |
| `maxGlobalConcurrent` | `lib/browser-control/browser/browserbase-client.ts` (semaphore) |

---

## Concurrency / lock primitive

Per-user and global concurrency requires a shared lock. The project uses Postgres (Drizzle) — there's no Redis dependency yet. **Use Postgres advisory locks** for v1:

```ts
// lib/browser-control/concurrency.ts

export async function acquireUserSlot(userId: string): Promise<{ release: () => Promise<void> }> {
  // Use a hash of userId as a 64-bit advisory lock id.
  const lockId = hashUserIdToBigInt(userId);
  // pg_try_advisory_lock returns true if acquired immediately.
  const acquired = await db.execute(sql`SELECT pg_try_advisory_lock(${lockId}) AS got`);
  if (!acquired[0]?.got) {
    throw new ConcurrentRunError(userId);
  }
  return {
    async release() {
      await db.execute(sql`SELECT pg_advisory_unlock(${lockId})`);
    },
  };
}
```

If `maxConcurrentPerUser > 1` is wanted later, switch to a counted semaphore (Postgres or Redis). v1 keeps it as a binary lock per user.

`acquireUserSlot` is called at the top of `runWebAutomation`. The lock is released in the `finally` block.

> **Why advisory locks over a DB row counter:** advisory locks are non-transactional and survive crashed clients within a connection lifetime. A row counter requires explicit cleanup logic if a process crashes mid-run.

---

## Daily quota check

```ts
// lib/browser-control/quota.ts

export async function checkDailyQuota(userId: string): Promise<void> {
  const since = new Date();
  since.setHours(0, 0, 0, 0); // midnight local — adjust to UTC if needed

  const counts = await db
    .select({
      total: sql<number>`count(*)`.as("total"),
      tier3: sql<number>`count(*) filter (where ${workflowRun.tier} = '3')`.as("tier3"),
    })
    .from(workflowRun)
    .where(and(eq(workflowRun.userId, userId), gte(workflowRun.createdAt, since)));

  const { total, tier3 } = counts[0] ?? { total: 0, tier3: 0 };
  if (total >= config.maxRunsPerUserPerDay) {
    throw new DailyQuotaExceededError(userId, "total", total, config.maxRunsPerUserPerDay);
  }
  // Tier-3 cap check happens after routing, since Tier 3 isn't decided yet here.
}
```

The Tier-3-specific quota is checked inside the router after the routing decision is made:

```ts
if (decision.tier === 3 && tier3CountToday >= config.maxTier3PerUserPerDay) {
  throw new DailyQuotaExceededError(userId, "tier3", tier3CountToday, config.maxTier3PerUserPerDay);
}
```

---

## Browserbase rate / pool budget

Browserbase plans have their own concurrency limit (e.g., 5, 25, 100 simultaneous sessions depending on tier). The application-level `maxGlobalConcurrent` is a soft cap that fails fast with a clear error rather than letting Browserbase reject mid-init.

Implement as a process-local semaphore:

```ts
// lib/browser-control/browser/browserbase-client.ts

let activeSessions = 0;

export async function setupSession(args: { userId: string }) {
  if (activeSessions >= config.maxGlobalConcurrent) {
    throw new GlobalConcurrencyExceededError();
  }
  activeSessions++;
  try {
    // ... actual Browserbase session creation
    return session;
  } catch (e) {
    activeSessions--;
    throw e;
  }
}

export async function teardownSession(session: BrowserbaseSession) {
  try {
    await session.close();
  } finally {
    activeSessions--;
  }
}
```

> **Note:** this counter is process-local. In a multi-instance deployment (Vercel functions are inherently multi-instance), this is approximate. Acceptable for v1 — Browserbase's own concurrency enforcement is the actual ceiling. If precise global limits become important, move to a Postgres or Redis counter.

---

## Watchdog: Tier 3 max duration

The orchestrator agent runs a loop. The watchdog kills the loop if the wall-clock or step count exceeds limits.

```ts
// lib/browser-control/orchestration/guardrails.ts

export class Guardrails {
  private startedAt = Date.now();
  private steps = 0;
  private completed = false;
  private failed: string | null = null;

  assertCanAct() {
    if (this.completed) throw new Error("Already completed");
    if (this.failed) throw new Error(this.failed);
    if (Date.now() - this.startedAt > config.tier3MaxDurationMs) {
      throw new TimeLimitExceededError();
    }
    if (this.steps >= config.tier3MaxSteps) {
      throw new StepLimitExceededError();
    }
    this.steps++;
  }

  signalComplete() {
    this.completed = true;
  }

  signalFail(reason: string) {
    this.failed = reason;
  }

  isDone() {
    return this.completed || this.failed !== null;
  }
}
```

The orchestrator loop checks `guardrails.isDone()` between iterations. When a limit error is thrown, the workflow exits cleanly to the validator (with `valid: false`), the run is marked `aborted`, no workflow is saved.

---

## Backpressure UX

When a quota or concurrency limit is hit, the user sees a specific error:

| Limit | User-facing message |
|---|---|
| Per-user concurrency | "Another web-automation task is already running. Wait for it to finish or cancel it." |
| Daily total | "You've reached your daily web-automation limit. Try again tomorrow." |
| Daily Tier 3 | (same — don't expose the tier distinction to the user) |
| Global concurrency | "The web-automation service is busy. Try again in a minute." |
| Time limit | "The task ran longer than expected and was stopped. You can try again with a more specific request." |
| Step limit | "The task became too complex. Try breaking it into smaller pieces." |

Each error is raised as a `kind: "failed"` progress event with the human message. The catalog tool's return value contains the structured error code for the chat model to reason over.

---

## Forward compatibility note

Every guardrail listed here is meant to evolve. The pattern of "env var with sensible default" makes it easy to:

- Tune for a specific enterprise customer (env override per project).
- Raise limits as Browserbase plans are upgraded.
- Lower limits during outages.

Implementers should NOT introduce hard-coded `8 * 60 * 1000` timeouts elsewhere in the code. If something needs a timeout, add a config entry.
