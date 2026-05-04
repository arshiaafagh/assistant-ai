/**
 * Phase 7 — Postgres advisory locks for per-user run concurrency.
 *
 * Why advisory locks:
 * - They are non-transactional and survive crashed clients within a connection
 *   lifetime. A row counter would require explicit cleanup logic if a process
 *   crashed mid-run.
 * - They are essentially free (no IO beyond a single SELECT) and atomic.
 *
 * v1 keeps maxConcurrentPerUser as a binary lock per user. If we later need
 * counted semaphores (`maxConcurrentPerUser > 1`) we'll switch to a counted
 * primitive (Postgres or Redis).
 *
 * See 12-config-and-guardrails.md.
 */

import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { ConcurrentRunError } from "@/lib/browser-control/errors";
import { db } from "@/lib/db";

/**
 * Hashes a user id (UUID string) to a deterministic signed bigint compatible
 * with Postgres' `pg_try_advisory_lock(bigint)`. We take the first 8 bytes
 * of SHA-256 and reinterpret as a signed 64-bit integer.
 */
function hashUserIdToBigInt(userId: string): bigint {
  const digest = createHash("sha256").update(userId).digest();
  // Read first 8 bytes as signed BE int64.
  return digest.readBigInt64BE(0);
}

export type RunSlot = {
  release: () => Promise<void>;
};

/**
 * Acquire a run slot for the given user. Throws ConcurrentRunError if the
 * user already holds one.
 *
 * The returned `release()` MUST be called in a finally block. Failing to
 * release leaks the slot until the underlying connection dies.
 */
export async function acquireUserSlot(userId: string): Promise<RunSlot> {
  const lockId = hashUserIdToBigInt(userId);
  const rows = await db.execute(
    sql`SELECT pg_try_advisory_lock(${lockId}) AS got`
  );
  // postgres-js returns rows as plain objects.
  const got =
    Array.isArray(rows) && rows[0] && (rows[0] as { got: boolean }).got;
  if (!got) {
    throw new ConcurrentRunError(userId);
  }
  return {
    async release() {
      await db.execute(sql`SELECT pg_advisory_unlock(${lockId})`);
    },
  };
}
