/**
 * Dev-only helper: create a test user with known credentials.
 * Usage: pnpm tsx scripts/dev/create-test-user.ts
 */
import { config } from "dotenv";
config({ path: ".env.local" });

import { genSaltSync, hashSync } from "bcrypt-ts";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";

if (process.env.NODE_ENV === "production") {
  console.error("refusing to run in production");
  process.exit(1);
}

async function main() {
  if (!process.env.POSTGRES_URL) {
    console.error("POSTGRES_URL is not set");
    process.exit(1);
  }

  const password = "testpassword123";
  const salt = genSaltSync(10);
  const hash = hashSync(password, salt);

  const client = postgres(process.env.POSTGRES_URL);
  const db = drizzle(client);

  // No unique constraint on email, so delete then insert.
  await db.execute(sql`DELETE FROM "User" WHERE email = 'test@test.com'`);
  const result = await db.execute(sql`
    INSERT INTO "User" (email, password, "emailVerified")
    VALUES ('test@test.com', ${hash}, true)
    RETURNING id, email
  `);

  const row = result[0] as { id: string; email: string };
  console.log("✅ Test user ready");
  console.log(`   id:       ${row.id}`);
  console.log("   email:    test@test.com");
  console.log("   password: testpassword123");
  console.log("   login at: http://localhost:3000/login");

  await client.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
