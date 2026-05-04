CREATE TABLE IF NOT EXISTS "BrowserWorkflow" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"intentDescription" text NOT NULL,
	"targetDomain" varchar(256) NOT NULL,
	"additionalDomains" json DEFAULT '[]'::json NOT NULL,
	"steps" json NOT NULL,
	"variables" json DEFAULT '[]'::json NOT NULL,
	"source" varchar NOT NULL,
	"handAuthoredId" text,
	"trustLevel" varchar DEFAULT 'unverified' NOT NULL,
	"status" varchar DEFAULT 'active' NOT NULL,
	"scope" varchar DEFAULT 'global' NOT NULL,
	"scopeData" json DEFAULT '{}'::json NOT NULL,
	"versionNumber" integer DEFAULT 1 NOT NULL,
	"previousVersionId" uuid,
	"runCount" integer DEFAULT 0 NOT NULL,
	"successCount" integer DEFAULT 0 NOT NULL,
	"failureCount" integer DEFAULT 0 NOT NULL,
	"lastUsedAt" timestamp DEFAULT now() NOT NULL,
	"createdByUserId" uuid,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "GeneratedFile" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" uuid NOT NULL,
	"chatId" uuid,
	"runId" text NOT NULL,
	"filename" text NOT NULL,
	"mediaType" text NOT NULL,
	"size" integer NOT NULL,
	"blobUrl" text NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "PlatformCredential" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" uuid NOT NULL,
	"platformDomain" varchar(256) NOT NULL,
	"label" text NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"authTag" text NOT NULL,
	"keyVersion" integer DEFAULT 1 NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "PlatformSession" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" uuid NOT NULL,
	"platformDomain" varchar(256) NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"authTag" text NOT NULL,
	"keyVersion" integer DEFAULT 1 NOT NULL,
	"lastUsedAt" timestamp DEFAULT now() NOT NULL,
	"expiresAt" timestamp NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "WorkflowRun" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workflowId" uuid,
	"userId" uuid NOT NULL,
	"chatId" uuid,
	"tier" varchar NOT NULL,
	"outcome" varchar NOT NULL,
	"goal" text NOT NULL,
	"failedStepIndex" integer,
	"browserbaseSessionId" text,
	"durationMs" integer,
	"errorSummary" text,
	"createdAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "BrowserWorkflow" ADD CONSTRAINT "BrowserWorkflow_createdByUserId_User_id_fk" FOREIGN KEY ("createdByUserId") REFERENCES "public"."User"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "GeneratedFile" ADD CONSTRAINT "GeneratedFile_userId_User_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "GeneratedFile" ADD CONSTRAINT "GeneratedFile_chatId_Chat_id_fk" FOREIGN KEY ("chatId") REFERENCES "public"."Chat"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "PlatformCredential" ADD CONSTRAINT "PlatformCredential_userId_User_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "PlatformSession" ADD CONSTRAINT "PlatformSession_userId_User_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_workflowId_BrowserWorkflow_id_fk" FOREIGN KEY ("workflowId") REFERENCES "public"."BrowserWorkflow"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_userId_User_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_chatId_Chat_id_fk" FOREIGN KEY ("chatId") REFERENCES "public"."Chat"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "BrowserWorkflow_domain_idx" ON "BrowserWorkflow" USING btree ("targetDomain");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "BrowserWorkflow_status_idx" ON "BrowserWorkflow" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "BrowserWorkflow_lastUsedAt_idx" ON "BrowserWorkflow" USING btree ("lastUsedAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "BrowserWorkflow_handAuthored_idx" ON "BrowserWorkflow" USING btree ("handAuthoredId");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "PlatformCredential_user_platform_unique" ON "PlatformCredential" USING btree ("userId","platformDomain");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "PlatformSession_user_platform_unique" ON "PlatformSession" USING btree ("userId","platformDomain");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "PlatformSession_expiresAt_idx" ON "PlatformSession" USING btree ("expiresAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "WorkflowRun_workflow_idx" ON "WorkflowRun" USING btree ("workflowId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "WorkflowRun_user_idx" ON "WorkflowRun" USING btree ("userId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "WorkflowRun_createdAt_idx" ON "WorkflowRun" USING btree ("createdAt");