-- Hand-written migration: add task FK and XOR check constraint to Stream table.
-- Steps 1-2 (ADD COLUMN taskId, DROP NOT NULL on chatId) were generated in
-- migration 0004. This migration handles the remaining structural changes.
--
-- Step 3 (safety check) — must be zero before applying step 4:
--   SELECT count(*) FROM "Stream" WHERE "chatId" IS NULL AND "taskId" IS NULL;
--
-- Step 4a: Add FK from Stream.taskId → task.id
DO $$ BEGIN
  ALTER TABLE "Stream"
    ADD CONSTRAINT "Stream_taskId_task_id_fk"
    FOREIGN KEY ("taskId") REFERENCES "task"("id") ON DELETE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

-- Step 4b: Enforce exactly one of chatId / taskId per row.
DO $$ BEGIN
  ALTER TABLE "Stream"
    ADD CONSTRAINT "stream_owner_xor"
    CHECK (
      (("chatId" IS NOT NULL)::int + ("taskId" IS NOT NULL)::int) = 1
    );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
