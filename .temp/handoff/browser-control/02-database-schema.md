# 02 — Database Schema

This document defines all new database tables. They are added to `lib/db/schema.ts` using Drizzle, following the existing patterns in that file.

> **Convention reminder:** existing tables in this project use PascalCase table names (`Chat`, `Message_v2`, `GeneratedFile`). New tables follow that convention.

---

## Tables to add

Four new tables. Drizzle definitions go at the bottom of `lib/db/schema.ts`. Migrations are generated via `drizzle-kit` (the project's existing config in `drizzle.config.ts`).

### 1. `BrowserWorkflow`

The global, learned-or-authored workflow definitions. Each row is a complete workflow.

```ts
export const browserWorkflow = pgTable(
  "BrowserWorkflow",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),

    // Human-readable name, used in UI and admin listings.
    // Examples: "Upload listing to MLS", "Submit invoice to vendor portal".
    name: text("name").notNull(),

    // One-sentence description used by the matcher to score intent similarity.
    // Examples: "uploads a property listing with documents to a real estate platform".
    intentDescription: text("intentDescription").notNull(),

    // Primary domain for matching. Workflows can navigate to other domains during
    // execution (multi-platform workflows are allowed) but the matcher uses this
    // for fast lookup.
    targetDomain: varchar("targetDomain", { length: 256 }).notNull(),

    // All domains this workflow may navigate to. Used for credential vault lookup
    // and to inform the user up front.
    additionalDomains: json("additionalDomains").$type<string[]>().notNull().default([]),

    // The step list. See lib/browser-control/types.ts for WorkflowStep schema.
    // This is the parameterized structure with {{variable}} placeholders.
    steps: json("steps").$type<WorkflowStep[]>().notNull(),

    // Variable manifest defining what the workflow expects at runtime.
    // See lib/browser-control/types.ts for VariableDef schema.
    variables: json("variables").$type<VariableDef[]>().notNull().default([]),

    // Workflow source. "hand-authored" workflows are file-defined and only
    // referenced here for analytics; their `steps` are pulled from code, not DB.
    source: varchar("source", {
      enum: ["ai-discovered", "hand-authored", "self-healed"],
    }).notNull(),

    // For hand-authored: matches the file id (e.g., "mls-upload-listing").
    // For ai-discovered: null.
    handAuthoredId: text("handAuthoredId"),

    // Trust lifecycle. See 14-validation-and-trust.md.
    trustLevel: varchar("trustLevel", {
      enum: ["unverified", "verified", "deprecated"],
    })
      .notNull()
      .default("unverified"),

    // Status. Soft-delete uses status="archived". The TTL cron sets this.
    status: varchar("status", {
      enum: ["active", "archived"],
    })
      .notNull()
      .default("active"),

    // Forward-compatible scoping. v1 always sets "global". Future phases
    // populate scopeData to narrow visibility (industry, region, user).
    scope: varchar("scope", {
      enum: ["global", "industry", "region", "user"],
    })
      .notNull()
      .default("global"),

    // Free-form scope data. v1: {}. Future: { industry, country, region, userId }.
    scopeData: json("scopeData").$type<Record<string, string>>().notNull().default({}),

    // Workflow versioning. Self-healing increments this and archives the prior row.
    versionNumber: integer("versionNumber").notNull().default(1),

    // Pointer to the previous version (when self-healing replaces a workflow).
    previousVersionId: uuid("previousVersionId"),

    // Aggregate counters used by the matcher tiebreaker and by analytics.
    runCount: integer("runCount").notNull().default(0),
    successCount: integer("successCount").notNull().default(0),
    failureCount: integer("failureCount").notNull().default(0),

    // TTL tracking. Cleanup cron uses lastUsedAt.
    lastUsedAt: timestamp("lastUsedAt").notNull().defaultNow(),

    createdByUserId: uuid("createdByUserId").references(() => user.id),
    createdAt: timestamp("createdAt").notNull().defaultNow(),
    updatedAt: timestamp("updatedAt").notNull().defaultNow(),
  },
  (table) => ({
    domainIdx: index("BrowserWorkflow_domain_idx").on(table.targetDomain),
    statusIdx: index("BrowserWorkflow_status_idx").on(table.status),
    lastUsedAtIdx: index("BrowserWorkflow_lastUsedAt_idx").on(table.lastUsedAt),
    handAuthoredIdx: index("BrowserWorkflow_handAuthored_idx").on(
      table.handAuthoredId
    ),
  })
);

export type BrowserWorkflow = InferSelectModel<typeof browserWorkflow>;
```

> **Why JSON columns for `steps` and `variables`:**
> Workflow steps are read and written together — fetching a workflow always means fetching all its steps. Splitting into a separate `WorkflowStep` table would mean N+1 reads with no benefit. The schema is enforced in TypeScript via Zod (see [01-architecture.md](./01-architecture.md) module layout — `lib/browser-control/types.ts`).

### 2. `WorkflowRun`

Append-only execution log. Used for TTL tracking, success/failure analytics, debugging, and the trust-promotion logic.

```ts
export const workflowRun = pgTable(
  "WorkflowRun",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),

    // The workflow that ran. Null for Tier 3 runs that did not produce a workflow
    // (e.g., validation failed, run aborted).
    workflowId: uuid("workflowId").references(() => browserWorkflow.id),

    // Which user invoked it.
    userId: uuid("userId")
      .notNull()
      .references(() => user.id),

    // The chat session that triggered the run. Useful for log lookup.
    chatId: uuid("chatId").references(() => chat.id),

    // Which tier actually executed.
    tier: varchar("tier", { enum: ["1", "2", "3"] }).notNull(),

    // Outcome. "self-healed" means started as Tier 2, ended as Tier 3.
    outcome: varchar("outcome", {
      enum: ["success", "failed", "self-healed", "aborted", "validation-failed"],
    }).notNull(),

    // The original user goal text (for debugging).
    goal: text("goal").notNull(),

    // Step where execution failed (Tier 2/3) or null (success).
    failedStepIndex: integer("failedStepIndex"),

    // Browserbase session id, for log retrieval.
    browserbaseSessionId: text("browserbaseSessionId"),

    // Total duration in ms.
    durationMs: integer("durationMs"),

    // Error summary (one line). Full stack traces stay in app logs.
    errorSummary: text("errorSummary"),

    createdAt: timestamp("createdAt").notNull().defaultNow(),
  },
  (table) => ({
    workflowIdx: index("WorkflowRun_workflow_idx").on(table.workflowId),
    userIdx: index("WorkflowRun_user_idx").on(table.userId),
    createdAtIdx: index("WorkflowRun_createdAt_idx").on(table.createdAt),
  })
);

export type WorkflowRun = InferSelectModel<typeof workflowRun>;
```

### 3. `PlatformCredential`

Encrypted credentials, scoped per `(user, platform)`. **Never queried from any AI-facing code path.** Only read by `lib/browser-control/credentials/inject.ts`.

```ts
export const platformCredential = pgTable(
  "PlatformCredential",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),

    userId: uuid("userId")
      .notNull()
      .references(() => user.id),

    // The platform identifier — primary domain (e.g., "trapmls.com").
    // Workflows look up by exact match.
    platformDomain: varchar("platformDomain", { length: 256 }).notNull(),

    // Display label shown in the credential management UI ("MLS Login").
    label: text("label").notNull(),

    // Encrypted blob. AES-256-GCM. Stores a JSON object: { username, password, ... }
    // The structure is flexible — some platforms have additional fields like account#.
    ciphertext: text("ciphertext").notNull(),

    // 12-byte IV (hex-encoded), per credential.
    iv: text("iv").notNull(),

    // 16-byte auth tag (hex-encoded).
    authTag: text("authTag").notNull(),

    // Encryption key version. Allows key rotation without re-encrypting all rows
    // at once. v1 starts at 1.
    keyVersion: integer("keyVersion").notNull().default(1),

    createdAt: timestamp("createdAt").notNull().defaultNow(),
    updatedAt: timestamp("updatedAt").notNull().defaultNow(),
  },
  (table) => ({
    userPlatformUnique: uniqueIndex("PlatformCredential_user_platform_unique").on(
      table.userId,
      table.platformDomain
    ),
  })
);

export type PlatformCredential = InferSelectModel<typeof platformCredential>;
```

### 4. `PlatformSession`

Persisted browser session state (cookies, localStorage). Enables the system to skip login when a previous session is still valid.

```ts
export const platformSession = pgTable(
  "PlatformSession",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),

    userId: uuid("userId")
      .notNull()
      .references(() => user.id),

    platformDomain: varchar("platformDomain", { length: 256 }).notNull(),

    // Encrypted JSON: { cookies: [...], localStorage: [...], origin: "..." }
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    authTag: text("authTag").notNull(),
    keyVersion: integer("keyVersion").notNull().default(1),

    // When the session was last successfully used.
    lastUsedAt: timestamp("lastUsedAt").notNull().defaultNow(),

    // Sessions older than this are auto-discarded (cookies expire).
    // Default: 14 days from createdAt or last refresh.
    expiresAt: timestamp("expiresAt").notNull(),

    createdAt: timestamp("createdAt").notNull().defaultNow(),
  },
  (table) => ({
    userPlatformUnique: uniqueIndex("PlatformSession_user_platform_unique").on(
      table.userId,
      table.platformDomain
    ),
    expiresAtIdx: index("PlatformSession_expiresAt_idx").on(table.expiresAt),
  })
);

export type PlatformSession = InferSelectModel<typeof platformSession>;
```

---

## TypeScript types for JSON columns

Definitions go in `lib/browser-control/types.ts`. These are also the runtime Zod validators (see usage in matchers and recorder).

```ts
import { z } from "zod";

// Step types.
export const StepTypeEnum = z.enum([
  "navigate",       // go to a URL
  "click",          // click an element
  "fill",           // fill an input (NOT for credentials — use credential_fill)
  "credential_fill",// fill a credential field — value injected outside AI
  "select",         // select dropdown option
  "upload",         // upload file(s)
  "wait",           // explicit wait / wait for selector
  "extract",        // extract structured data from the page (binds to a variable)
  "tool_call",      // invoke an OI catalog tool (code-execution, research, etc.)
  "assert",         // verify a page state — fails the run if not met
]);

export const SelectorSchema = z.object({
  primary: z.string(),
  fallbacks: z.array(z.string()).default([]),
  // Optional human description, helps the self-healer reason about intent.
  description: z.string().optional(),
});

export const WorkflowStepSchema = z.object({
  id: z.string(),                       // stable id within the workflow
  type: StepTypeEnum,
  selector: SelectorSchema.optional(),  // not required for navigate / wait / tool_call
  url: z.string().optional(),           // navigate
  value: z.string().nullable().optional(), // fill — supports {{variable}} interpolation
  options: z.record(z.string(), z.unknown()).optional(), // type-specific options
  // Only for credential_fill:
  credentialField: z
    .enum(["username", "password", "totp", "custom"])
    .optional(),
  customCredentialKey: z.string().optional(),
  // Only for extract:
  extractSchema: z.unknown().optional(),
  outputBinding: z.string().optional(), // names the variable that captures the output
  // Only for tool_call:
  toolId: z.string().optional(),        // matches an OI catalog tool id
  toolInput: z.record(z.string(), z.unknown()).optional(),
  // Wait specifications.
  waitForSelector: z.string().optional(),
  waitMs: z.number().int().nonnegative().optional(),
  // Step-level retry policy.
  retries: z.number().int().nonnegative().default(0),
  // Human description for the UI step list ("Click upload button").
  description: z.string(),
});

export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;

export const VariableDefSchema = z.object({
  name: z.string(),                     // e.g., "address"
  type: z.enum(["text", "number", "date", "file", "fileArray", "credential"]),
  description: z.string(),              // "Property address"
  required: z.boolean().default(true),
  // For credential type, the platformDomain it maps to in the vault.
  credentialPlatform: z.string().optional(),
});

export type VariableDef = z.infer<typeof VariableDefSchema>;
```

These types are also exported as TypeScript types for use in the Drizzle JSON column type parameters above.

---

## Migrations

Generated with the project's existing tooling:

```bash
pnpm drizzle-kit generate
pnpm drizzle-kit migrate
```

The generated SQL goes in `lib/db/migrations/` (existing path per `drizzle.config.ts`). Review the generated migration manually before running — Drizzle has been known to produce non-optimal index ordering on enum columns.

**v1 migration must include:**
- All four tables.
- All indexes listed above.
- A unique constraint on `(userId, platformDomain)` for both `PlatformCredential` and `PlatformSession`.

---

## Index reasoning

Why these specific indexes:

- `BrowserWorkflow_domain_idx`: matcher's first lookup is by `targetDomain`. Cardinality is high; this index is mandatory.
- `BrowserWorkflow_status_idx`: cleanup cron filters `status = 'active'`. Without this index, scanning would slow as the table grows.
- `BrowserWorkflow_lastUsedAt_idx`: cleanup cron's TTL query (`WHERE lastUsedAt < NOW() - INTERVAL '30 days'`).
- `BrowserWorkflow_handAuthored_idx`: hand-authored registry on startup may sync IDs with DB rows.
- `WorkflowRun_workflow_idx`: trust-promotion check (count of distinct successful users per workflow).
- `WorkflowRun_user_idx`: per-user run history.
- `WorkflowRun_createdAt_idx`: time-window analytics queries.
- `PlatformCredential_user_platform_unique`: prevents duplicate credentials per user per platform; also serves as the lookup index.
- `PlatformSession_user_platform_unique`: same logic; combined with `expiresAt_idx` for cleanup queries.

---

## Notes for implementing agents

- **Do NOT** add a separate "CredentialAccess" audit log table for v1. It's a future addition, but adding it now without a clear spec is scope creep.
- **Do NOT** add full-text search columns on `intentDescription`. The matcher uses LLM-based scoring (see [03-tier-routing.md](./03-tier-routing.md)) — there's no `tsvector` here in v1.
- **Do NOT** make `BrowserWorkflow.steps` a separate table. The current shape is intentional. See the "why JSON columns" callout above.
- The `BrowserWorkflow.previousVersionId` column is **not** a foreign key. We don't want a delete cascade or referential integrity constraint here — old versions may be hard-deleted independently of the chain.
- All `timestamp` columns use `defaultNow()` to match the existing schema's pattern. Do not add `withTimezone: true` — the existing schema does not use it.
