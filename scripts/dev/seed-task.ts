/**
 * Dev-only helper: create a task row + emit `task.created` to Inngest.
 *
 * Usage (with the dev Inngest server running):
 *   pnpm tsx scripts/dev/seed-task.ts "research the latest LLM papers"
 *
 * The script reads the first user from the database (or creates a guest)
 * so you don't need to pass a userId. Refuses to run unless
 * `NODE_ENV !== "production"`.
 */
import { config } from "dotenv";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

config({ path: ".env.local" });

if (process.env.NODE_ENV === "production") {
  console.error("[seed-task] refusing to run in production");
  process.exit(1);
}

async function main() {
  const goal = process.argv.slice(2).join(" ").trim();
  if (!goal) {
    console.error('Usage: pnpm tsx scripts/dev/seed-task.ts "<goal>"');
    process.exit(1);
  }

  if (!process.env.POSTGRES_URL) {
    console.error("POSTGRES_URL is not set");
    process.exit(1);
  }

  const client = postgres(process.env.POSTGRES_URL);
  const db = drizzle(client);

  // Always target the canonical dev test user (test@test.com).
  // Run `pnpm tsx scripts/dev/create-test-user.ts` if it doesn't exist yet.
  const DEV_EMAIL = "test@test.com";
  const users = await db.execute<{ id: string }>(
    sql`SELECT id FROM "User" WHERE email = ${DEV_EMAIL} LIMIT 1`
  );
  let userId = users[0]?.id;
  if (!userId) {
    throw new Error(
      `Dev test user not found. Run: pnpm tsx scripts/dev/create-test-user.ts`
    );
  }

  const channelId = `dev-${Date.now()}`;
  const taskRows = await db.execute<{ id: string }>(
    sql`INSERT INTO "task" ("userId", "triggerKind", "goal", "channelId", "status")
        VALUES (${userId}, 'manual', ${goal}, ${channelId}, 'pending')
        RETURNING id`
  );
  const taskId = taskRows[0]?.id;
  if (!taskId) {
    throw new Error("failed to create task row");
  }

  console.log("[seed-task] created task", { taskId, userId, channelId });

  // Emit task.created — target the local dev server.
  const { Inngest } = await import("inngest");
  const inngest = new Inngest({
    id: "chatbot",
    eventKey: process.env.INNGEST_EVENT_KEY ?? "dev",
    baseUrl: process.env.INNGEST_BASE_URL ?? "http://localhost:8288",
  });

  const result = await inngest.send({
    name: "task.created",
    data: { taskId, userId },
  });
  console.log("[seed-task] event sent", result);
  await client.end();
}

main().catch((error) => {
  console.error("[seed-task] failed", error);
  process.exit(1);
});
