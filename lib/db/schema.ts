import type { InferSelectModel } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  foreignKey,
  index,
  integer,
  json,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { VariableDef, WorkflowStep } from "../browser-control/types";

export const user = pgTable("User", {
  id: uuid("id").primaryKey().notNull().defaultRandom(),
  email: varchar("email", { length: 64 }).notNull(),
  password: varchar("password", { length: 64 }),
  name: text("name"),
  emailVerified: boolean("emailVerified").notNull().default(false),
  image: text("image"),
  isAnonymous: boolean("isAnonymous").notNull().default(false),
  createdAt: timestamp("createdAt").notNull().defaultNow(),
  updatedAt: timestamp("updatedAt").notNull().defaultNow(),
});

export type User = InferSelectModel<typeof user>;

export const chat = pgTable("Chat", {
  id: uuid("id").primaryKey().notNull().defaultRandom(),
  createdAt: timestamp("createdAt").notNull(),
  title: text("title").notNull(),
  userId: uuid("userId")
    .notNull()
    .references(() => user.id),
  visibility: varchar("visibility", { enum: ["public", "private"] })
    .notNull()
    .default("private"),
});

export type Chat = InferSelectModel<typeof chat>;

export const message = pgTable("Message_v2", {
  id: uuid("id").primaryKey().notNull().defaultRandom(),
  chatId: uuid("chatId")
    .notNull()
    .references(() => chat.id),
  role: varchar("role").notNull(),
  parts: json("parts").notNull(),
  attachments: json("attachments").notNull(),
  createdAt: timestamp("createdAt").notNull(),
});

export type DBMessage = InferSelectModel<typeof message>;

export const vote = pgTable(
  "Vote_v2",
  {
    chatId: uuid("chatId")
      .notNull()
      .references(() => chat.id),
    messageId: uuid("messageId")
      .notNull()
      .references(() => message.id),
    isUpvoted: boolean("isUpvoted").notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.chatId, table.messageId] }),
  })
);

export type Vote = InferSelectModel<typeof vote>;

export const document = pgTable(
  "Document",
  {
    id: uuid("id").notNull().defaultRandom(),
    createdAt: timestamp("createdAt").notNull(),
    title: text("title").notNull(),
    content: text("content"),
    kind: varchar("text", { enum: ["text", "code", "image", "sheet"] })
      .notNull()
      .default("text"),
    userId: uuid("userId")
      .notNull()
      .references(() => user.id),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.id, table.createdAt] }),
  })
);

export type Document = InferSelectModel<typeof document>;

export const suggestion = pgTable(
  "Suggestion",
  {
    id: uuid("id").notNull().defaultRandom(),
    documentId: uuid("documentId").notNull(),
    documentCreatedAt: timestamp("documentCreatedAt").notNull(),
    originalText: text("originalText").notNull(),
    suggestedText: text("suggestedText").notNull(),
    description: text("description"),
    isResolved: boolean("isResolved").notNull().default(false),
    userId: uuid("userId")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("createdAt").notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.id] }),
    documentRef: foreignKey({
      columns: [table.documentId, table.documentCreatedAt],
      foreignColumns: [document.id, document.createdAt],
    }),
  })
);

export type Suggestion = InferSelectModel<typeof suggestion>;

export const stream = pgTable(
  "Stream",
  {
    id: uuid("id").notNull().defaultRandom(),
    chatId: uuid("chatId"),
    taskId: uuid("taskId"),
    createdAt: timestamp("createdAt").notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.id] }),
    chatRef: foreignKey({
      columns: [table.chatId],
      foreignColumns: [chat.id],
    }),
    // taskRef FK added via hand-written migration 0005 to avoid
    // ordering issues (task table declared after stream in this file).
    taskIdx: index("Stream_taskId_idx").on(table.taskId),
  })
);

export type Stream = InferSelectModel<typeof stream>;

export const generatedFile = pgTable("GeneratedFile", {
  id: uuid("id").primaryKey().notNull().defaultRandom(),
  userId: uuid("userId")
    .notNull()
    .references(() => user.id),
  chatId: uuid("chatId").references(() => chat.id),
  runId: text("runId").notNull(),
  filename: text("filename").notNull(),
  mediaType: text("mediaType").notNull(),
  size: integer("size").notNull(),
  blobUrl: text("blobUrl").notNull(),
  createdAt: timestamp("createdAt").notNull().defaultNow(),
});

export type GeneratedFileRow = InferSelectModel<typeof generatedFile>;

// ─── Browser Control ─────────────────────────────────────────────────────────

export const browserWorkflow = pgTable(
  "BrowserWorkflow",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),
    name: text("name").notNull(),
    intentDescription: text("intentDescription").notNull(),
    targetDomain: varchar("targetDomain", { length: 256 }).notNull(),
    additionalDomains: json("additionalDomains")
      .$type<string[]>()
      .notNull()
      .default([]),
    steps: json("steps").$type<WorkflowStep[]>().notNull(),
    variables: json("variables")
      .$type<VariableDef[]>()
      .notNull()
      .default([]),
    source: varchar("source", {
      enum: ["ai-discovered", "hand-authored", "self-healed"],
    }).notNull(),
    handAuthoredId: text("handAuthoredId"),
    trustLevel: varchar("trustLevel", {
      enum: ["unverified", "verified", "deprecated"],
    })
      .notNull()
      .default("unverified"),
    status: varchar("status", {
      enum: ["active", "archived"],
    })
      .notNull()
      .default("active"),
    scope: varchar("scope", {
      enum: ["global", "industry", "region", "user"],
    })
      .notNull()
      .default("global"),
    scopeData: json("scopeData")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    versionNumber: integer("versionNumber").notNull().default(1),
    // Not a FK — old versions may be hard-deleted independently of the chain.
    previousVersionId: uuid("previousVersionId"),
    runCount: integer("runCount").notNull().default(0),
    successCount: integer("successCount").notNull().default(0),
    failureCount: integer("failureCount").notNull().default(0),
    lastUsedAt: timestamp("lastUsedAt").notNull().defaultNow(),
    createdByUserId: uuid("createdByUserId").references(() => user.id),
    createdAt: timestamp("createdAt").notNull().defaultNow(),
    updatedAt: timestamp("updatedAt").notNull().defaultNow(),
  },
  (table) => ({
    domainIdx: index("BrowserWorkflow_domain_idx").on(table.targetDomain),
    statusIdx: index("BrowserWorkflow_status_idx").on(table.status),
    lastUsedAtIdx: index("BrowserWorkflow_lastUsedAt_idx").on(
      table.lastUsedAt,
    ),
    handAuthoredIdx: index("BrowserWorkflow_handAuthored_idx").on(
      table.handAuthoredId,
    ),
  }),
);

export type BrowserWorkflow = InferSelectModel<typeof browserWorkflow>;

export const workflowRun = pgTable(
  "WorkflowRun",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),
    workflowId: uuid("workflowId").references(() => browserWorkflow.id),
    userId: uuid("userId")
      .notNull()
      .references(() => user.id),
    chatId: uuid("chatId").references(() => chat.id),
    tier: varchar("tier", { enum: ["1", "2", "3"] }).notNull(),
    outcome: varchar("outcome", {
      enum: [
        "success",
        "failed",
        "self-healed",
        "aborted",
        "validation-failed",
      ],
    }).notNull(),
    goal: text("goal").notNull(),
    failedStepIndex: integer("failedStepIndex"),
    browserbaseSessionId: text("browserbaseSessionId"),
    durationMs: integer("durationMs"),
    errorSummary: text("errorSummary"),
    createdAt: timestamp("createdAt").notNull().defaultNow(),
  },
  (table) => ({
    workflowIdx: index("WorkflowRun_workflow_idx").on(table.workflowId),
    userIdx: index("WorkflowRun_user_idx").on(table.userId),
    createdAtIdx: index("WorkflowRun_createdAt_idx").on(table.createdAt),
  }),
);

export type WorkflowRun = InferSelectModel<typeof workflowRun>;

export const platformCredential = pgTable(
  "PlatformCredential",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),
    userId: uuid("userId")
      .notNull()
      .references(() => user.id),
    platformDomain: varchar("platformDomain", { length: 256 }).notNull(),
    label: text("label").notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    authTag: text("authTag").notNull(),
    keyVersion: integer("keyVersion").notNull().default(1),
    createdAt: timestamp("createdAt").notNull().defaultNow(),
    updatedAt: timestamp("updatedAt").notNull().defaultNow(),
  },
  (table) => ({
    userPlatformUnique: uniqueIndex(
      "PlatformCredential_user_platform_unique",
    ).on(table.userId, table.platformDomain),
  }),
);

export type PlatformCredential = InferSelectModel<typeof platformCredential>;

export const platformSession = pgTable(
  "PlatformSession",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),
    userId: uuid("userId")
      .notNull()
      .references(() => user.id),
    platformDomain: varchar("platformDomain", { length: 256 }).notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    authTag: text("authTag").notNull(),
    keyVersion: integer("keyVersion").notNull().default(1),
    lastUsedAt: timestamp("lastUsedAt").notNull().defaultNow(),
    expiresAt: timestamp("expiresAt").notNull(),
    createdAt: timestamp("createdAt").notNull().defaultNow(),
  },
  (table) => ({
    userPlatformUnique: uniqueIndex(
      "PlatformSession_user_platform_unique",
    ).on(table.userId, table.platformDomain),
    expiresAtIdx: index("PlatformSession_expiresAt_idx").on(table.expiresAt),
  }),
);

export type PlatformSession = InferSelectModel<typeof platformSession>;

// ─── Agentic Platform ────────────────────────────────────────────────────────

/**
 * task_schedule must be declared before task because task holds a FK to it.
 * lastTaskId is a plain uuid (no FK) to avoid the circular dependency.
 */
export const taskSchedule = pgTable(
  "task_schedule",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),
    userId: uuid("userId")
      .notNull()
      .references(() => user.id),
    name: text("name").notNull(),
    goal: text("goal").notNull(),
    kind: varchar("kind", { enum: ["one-shot", "cron"] }).notNull(),
    cronExpr: text("cronExpr"),
    runAt: timestamp("runAt"),
    timezone: text("timezone").notNull().default("UTC"),
    enabled: boolean("enabled").notNull().default(true),
    lastRunAt: timestamp("lastRunAt"),
    lastTaskId: uuid("lastTaskId"),
    createdAt: timestamp("createdAt").notNull().defaultNow(),
    updatedAt: timestamp("updatedAt").notNull().defaultNow(),
  },
  (table) => ({
    userIdx: index("task_schedule_user_idx").on(table.userId),
    enabledIdx: index("task_schedule_enabled_idx").on(table.enabled),
  }),
);

export type TaskSchedule = InferSelectModel<typeof taskSchedule>;

export const task = pgTable(
  "task",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),
    userId: uuid("userId")
      .notNull()
      .references(() => user.id),
    chatId: uuid("chatId").references(() => chat.id),
    parentTaskId: uuid("parentTaskId").references(
      (): AnyPgColumn => task.id,
    ),
    triggerKind: varchar("triggerKind", {
      enum: ["chat", "schedule", "cron", "manual"],
    }).notNull(),
    scheduleId: uuid("scheduleId").references(() => taskSchedule.id),
    goal: text("goal").notNull(),
    status: varchar("status", {
      enum: [
        "pending",
        "planning",
        "awaiting_approval",
        "running",
        "paused",
        "completed",
        "failed",
        "cancelled",
      ],
    })
      .notNull()
      .default("pending"),
    tier: varchar("tier", { enum: ["1", "2", "3"] }),
    approvalRequiredAt: timestamp("approvalRequiredAt"),
    approvedAt: timestamp("approvedAt"),
    approvedByUserId: uuid("approvedByUserId").references(() => user.id),
    plan: json("plan"),
    result: json("result"),
    error: text("error"),
    inngestRunId: text("inngestRunId"),
    channelId: text("channelId").notNull(),
    costUsdMicros: integer("costUsdMicros").notNull().default(0),
    maxCostUsdMicros: integer("maxCostUsdMicros"),
    tokensInput: integer("tokensInput").notNull().default(0),
    tokensOutput: integer("tokensOutput").notNull().default(0),
    startedAt: timestamp("startedAt"),
    completedAt: timestamp("completedAt"),
    createdAt: timestamp("createdAt").notNull().defaultNow(),
    updatedAt: timestamp("updatedAt").notNull().defaultNow(),
  },
  (table) => ({
    userIdx: index("task_user_idx").on(table.userId),
    chatIdx: index("task_chat_idx").on(table.chatId),
    statusIdx: index("task_status_idx").on(table.status),
    parentIdx: index("task_parent_idx").on(table.parentTaskId),
    scheduleIdx: index("task_schedule_idx").on(table.scheduleId),
    createdAtIdx: index("task_createdAt_idx").on(table.createdAt),
  }),
);

export type Task = InferSelectModel<typeof task>;

export const taskStep = pgTable(
  "task_step",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),
    taskId: uuid("taskId")
      .notNull()
      .references(() => task.id, { onDelete: "cascade" }),
    nodeId: text("nodeId").notNull(),
    parentNodeId: text("parentNodeId"),
    kind: varchar("kind", {
      enum: ["plan", "tool", "subagent", "approval-gate", "synthesize"],
    }).notNull(),
    toolId: text("toolId"),
    modelId: text("modelId"),
    status: varchar("status", {
      enum: ["pending", "running", "done", "failed", "skipped", "cancelled"],
    })
      .notNull()
      .default("pending"),
    input: json("input"),
    output: json("output"),
    error: text("error"),
    tokensInput: integer("tokensInput").notNull().default(0),
    tokensOutput: integer("tokensOutput").notNull().default(0),
    costUsdMicros: integer("costUsdMicros").notNull().default(0),
    attemptCount: integer("attemptCount").notNull().default(0),
    startedAt: timestamp("startedAt"),
    completedAt: timestamp("completedAt"),
  },
  (table) => ({
    taskNodeUnique: uniqueIndex("task_step_taskId_nodeId_unique").on(
      table.taskId,
      table.nodeId,
    ),
  }),
);

export type TaskStep = InferSelectModel<typeof taskStep>;

export const taskEvent = pgTable(
  "task_event",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),
    taskId: uuid("taskId")
      .notNull()
      .references(() => task.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    payload: json("payload"),
    createdAt: timestamp("createdAt").notNull().defaultNow(),
  },
  (table) => ({
    taskSeqUnique: uniqueIndex("task_event_taskId_seq_unique").on(
      table.taskId,
      table.seq,
    ),
  }),
);

export type TaskEvent = InferSelectModel<typeof taskEvent>;

export const taskAudit = pgTable(
  "task_audit",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),
    taskId: uuid("taskId")
      .notNull()
      .references(() => task.id, { onDelete: "cascade" }),
    actorUserId: uuid("actorUserId").references(() => user.id),
    kind: varchar("kind", {
      enum: [
        "approve",
        "deny",
        "cancel",
        "plan-override",
        "cost-cap-hit",
        "procedure-resolved",
        "node-retry",
        "node-skipped",
      ],
    }).notNull(),
    payload: json("payload"),
    createdAt: timestamp("createdAt").notNull().defaultNow(),
  },
  (table) => ({
    taskCreatedAtIdx: index("task_audit_taskId_createdAt_idx").on(
      table.taskId,
      table.createdAt,
    ),
  }),
);

export type TaskAudit = InferSelectModel<typeof taskAudit>;
