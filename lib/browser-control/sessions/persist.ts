/**
 * Save platform session cookies after a successful authenticated run.
 *
 * Hard rules:
 * - Cookies are encrypted at rest with the same vault key as credentials.
 * - This module NEVER logs cookie values, names, or domains.
 *
 * See 08-credentials-and-sessions.md.
 */

import { encrypt } from "@/lib/browser-control/credentials/vault";
import type {
  SessionBlob,
  SessionContext,
} from "@/lib/browser-control/sessions/types";
import { db } from "@/lib/db";
import { platformSession } from "@/lib/db/schema";

const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

export async function persistSession(args: {
  userId: string;
  platformDomain: string;
  context: SessionContext;
}): Promise<{ saved: boolean }> {
  const cookies = await args.context.cookies();
  const relevant = cookies.filter(
    (c) =>
      c.domain.endsWith(args.platformDomain) ||
      c.domain.endsWith(`.${args.platformDomain}`)
  );
  if (relevant.length === 0) {
    return { saved: false };
  }

  const blob: SessionBlob = {
    cookies: relevant,
    capturedAt: Date.now(),
  };

  const enc = encrypt(JSON.stringify(blob));

  // Soonest cookie expiry, capped at 14 days.
  const cookieExpiriesSec = relevant.map((c) => c.expires).filter((e) => e > 0);
  const earliestSec =
    cookieExpiriesSec.length > 0
      ? cookieExpiriesSec.reduce(
          (min, e) => Math.min(min, e),
          Number.POSITIVE_INFINITY
        )
      : Number.POSITIVE_INFINITY;
  const expiresAt = new Date(
    Math.min(
      Date.now() + FOURTEEN_DAYS_MS,
      earliestSec === Number.POSITIVE_INFINITY
        ? Date.now() + FOURTEEN_DAYS_MS
        : earliestSec * 1000
    )
  );

  await db
    .insert(platformSession)
    .values({
      userId: args.userId,
      platformDomain: args.platformDomain,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      keyVersion: enc.keyVersion,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [platformSession.userId, platformSession.platformDomain],
      set: {
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        authTag: enc.authTag,
        keyVersion: enc.keyVersion,
        lastUsedAt: new Date(),
        expiresAt,
      },
    });

  return { saved: true };
}
