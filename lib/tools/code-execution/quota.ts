import "server-only";

import { createClient } from "redis";
import { CODE_EXECUTION_LIMITS } from "./config";

let client: ReturnType<typeof createClient> | null = null;
let clientInitFailed = false;

function isValidRedisUrl(value: string | undefined): value is string {
  if (!value) {
    return false;
  }
  try {
    const parsed = new URL(value);
    // redis package only accepts redis:, rediss:, redis-socket:, redis-sentinel:.
    // Anything else (e.g. a placeholder like "****") is treated as unconfigured.
    return /^(rediss?|redis-(socket|sentinel)):$/.test(parsed.protocol);
  } catch {
    return false;
  }
}

function getClient() {
  if (client || clientInitFailed) {
    return client;
  }
  if (!isValidRedisUrl(process.env.REDIS_URL)) {
    clientInitFailed = true;
    return null;
  }
  try {
    client = createClient({ url: process.env.REDIS_URL });
    client.on("error", () => undefined);
    client.connect().catch(() => {
      client = null;
    });
  } catch {
    client = null;
    clientInitFailed = true;
  }
  return client;
}

function todayKey() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

export async function checkDailyQuota(userId: string): Promise<void> {
  const redis = getClient();
  if (!redis?.isReady) {
    return;
  }

  try {
    const key = `codeexec:daily:${userId}:${todayKey()}`;
    const [count] = await redis
      .multi()
      .incr(key)
      .expire(key, 26 * 60 * 60, "NX")
      .exec();

    if (
      typeof count === "number" &&
      count > CODE_EXECUTION_LIMITS.maxRunsPerUserPerDay
    ) {
      throw new Error(
        `Daily code execution limit reached (${CODE_EXECUTION_LIMITS.maxRunsPerUserPerDay} runs per day).`
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("limit reached")) {
      throw err;
    }
  }
}

export async function acquireSlot(userId: string): Promise<() => Promise<void>> {
  const redis = getClient();

  if (!redis?.isReady) {
    return async () => undefined;
  }

  const key = `codeexec:concurrent:${userId}`;

  const [count] = await redis
    .multi()
    .incr(key)
    .expire(key, 120, "NX")
    .exec();

  if (
    typeof count === "number" &&
    count > CODE_EXECUTION_LIMITS.maxConcurrentPerUser
  ) {
    await redis.decr(key).catch(() => undefined);
    throw new Error(
      `Too many concurrent code executions (max ${CODE_EXECUTION_LIMITS.maxConcurrentPerUser}).`
    );
  }

  const release = async () => {
    await redis.decr(key).catch(() => undefined);
  };

  return release;
}
