/**
 * Restore platform session cookies before a run begins.
 *
 * Hard rules:
 * - Skips expired sessions cleanly (returns { restored: false }).
 * - Never logs cookie payloads.
 *
 * See 08-credentials-and-sessions.md.
 */

import { and, eq } from "drizzle-orm";
import { decrypt } from "@/lib/browser-control/credentials/vault";
import type {
  SessionBlob,
  SessionContext,
} from "@/lib/browser-control/sessions/types";
import { db } from "@/lib/db";
import { platformSession } from "@/lib/db/schema";

export async function restoreSession(args: {
  userId: string;
  platformDomain: string;
  context: SessionContext;
}): Promise<{ restored: boolean }> {
  const row = await db.query.platformSession.findFirst({
    where: and(
      eq(platformSession.userId, args.userId),
      eq(platformSession.platformDomain, args.platformDomain)
    ),
  });
  if (!row) {
    return { restored: false };
  }
  if (row.expiresAt.getTime() < Date.now()) {
    return { restored: false };
  }

  const plaintext = decrypt({
    ciphertext: row.ciphertext,
    iv: row.iv,
    authTag: row.authTag,
    keyVersion: row.keyVersion,
  });
  const blob = JSON.parse(plaintext) as SessionBlob;
  if (!Array.isArray(blob.cookies) || blob.cookies.length === 0) {
    return { restored: false };
  }

  await args.context.addCookies(blob.cookies);

  // Touch lastUsedAt — no plaintext written.
  await db
    .update(platformSession)
    .set({ lastUsedAt: new Date() })
    .where(
      and(
        eq(platformSession.userId, args.userId),
        eq(platformSession.platformDomain, args.platformDomain)
      )
    );

  return { restored: true };
}

export async function discardSession(args: {
  userId: string;
  platformDomain: string;
}): Promise<void> {
  await db
    .delete(platformSession)
    .where(
      and(
        eq(platformSession.userId, args.userId),
        eq(platformSession.platformDomain, args.platformDomain)
      )
    );
}
