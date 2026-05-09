export function isValidRedisUrl(value: string | undefined): value is string {
  if (!value) {
    return false;
  }

  try {
    const parsed = new URL(value);
    // The redis package only accepts Redis wire-protocol URLs.
    return /^(rediss?|redis-(socket|sentinel)):$/.test(parsed.protocol);
  } catch {
    return false;
  }
}

export function getRedisUrl(): string | undefined {
  const redisUrl = process.env.REDIS_URL;
  return isValidRedisUrl(redisUrl) ? redisUrl : undefined;
}
