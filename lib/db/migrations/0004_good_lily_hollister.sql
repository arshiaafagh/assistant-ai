CREATE TABLE IF NOT EXISTS "task" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" uuid NOT NULL,
	"chatId" uuid,
	"parentTaskId" uuid,
	"triggerKind" varchar NOT NULL,
	"scheduleId" uuid,
	"goal" text NOT NULL,
	"status" varchar DEFAULT 'pending' NOT NULL,
	"tier" varchar,
	"approvalRequiredAt" timestamp,
	"approvedAt" timestamp,
	"approvedByUserId" uuid,
	"plan" json,
	"result" json,
	"error" text,
	"inngestRunId" text,
	"channelId" text NOT NULL,
	"costUsdMicros" integer DEFAULT 0 NOT NULL,
	"maxCostUsdMicros" integer,
	"tokensInput" integer DEFAULT 0 NOT NULL,
	"tokensOutput" integer DEFAULT 0 NOT NULL,
	"startedAt" timestamp,
	"completedAt" timestamp,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"taskId" uuid NOT NULL,
	"actorUserId" uuid,
	"kind" varchar NOT NULL,
	"payload" json,
	"createdAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"taskId" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"payload" json,
	"createdAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_schedule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" uuid NOT NULL,
	"name" text NOT NULL,
	"goal" text NOT NULL,
	"kind" varchar NOT NULL,
	"cronExpr" text,
	"runAt" timestamp,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"lastRunAt" timestamp,
	"lastTaskId" uuid,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_step" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"taskId" uuid NOT NULL,
	"nodeId" text NOT NULL,
	"parentNodeId" text,
	"kind" varchar NOT NULL,
	"toolId" text,
	"modelId" text,
	"status" varchar DEFAULT 'pending' NOT NULL,
	"input" json,
	"output" json,
	"error" text,
	"tokensInput" integer DEFAULT 0 NOT NULL,
	"tokensOutput" integer DEFAULT 0 NOT NULL,
	"costUsdMicros" integer DEFAULT 0 NOT NULL,
	"attemptCount" integer DEFAULT 0 NOT NULL,
	"startedAt" timestamp,
	"completedAt" timestamp
);
--> statement-breakpoint
ALTER TABLE "Stream" ALTER COLUMN "chatId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "Stream" ADD COLUMN "taskId" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "task" ADD CONSTRAINT "task_userId_User_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "task" ADD CONSTRAINT "task_chatId_Chat_id_fk" FOREIGN KEY ("chatId") REFERENCES "public"."Chat"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "task" ADD CONSTRAINT "task_parentTaskId_task_id_fk" FOREIGN KEY ("parentTaskId") REFERENCES "public"."task"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "task" ADD CONSTRAINT "task_scheduleId_task_schedule_id_fk" FOREIGN KEY ("scheduleId") REFERENCES "public"."task_schedule"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "task" ADD CONSTRAINT "task_approvedByUserId_User_id_fk" FOREIGN KEY ("approvedByUserId") REFERENCES "public"."User"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "task_audit" ADD CONSTRAINT "task_audit_taskId_task_id_fk" FOREIGN KEY ("taskId") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "task_audit" ADD CONSTRAINT "task_audit_actorUserId_User_id_fk" FOREIGN KEY ("actorUserId") REFERENCES "public"."User"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "task_event" ADD CONSTRAINT "task_event_taskId_task_id_fk" FOREIGN KEY ("taskId") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_userId_User_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "task_step" ADD CONSTRAINT "task_step_taskId_task_id_fk" FOREIGN KEY ("taskId") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_user_idx" ON "task" USING btree ("userId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_chat_idx" ON "task" USING btree ("chatId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_status_idx" ON "task" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_parent_idx" ON "task" USING btree ("parentTaskId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_schedule_idx" ON "task" USING btree ("scheduleId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_createdAt_idx" ON "task" USING btree ("createdAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_audit_taskId_createdAt_idx" ON "task_audit" USING btree ("taskId","createdAt");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "task_event_taskId_seq_unique" ON "task_event" USING btree ("taskId","seq");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_schedule_user_idx" ON "task_schedule" USING btree ("userId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_schedule_enabled_idx" ON "task_schedule" USING btree ("enabled");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "task_step_taskId_nodeId_unique" ON "task_step" USING btree ("taskId","nodeId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "Stream_taskId_idx" ON "Stream" USING btree ("taskId");