/**
 * POST /api/credentials/store
 *
 * Encrypts a credential bundle and writes (or updates) the vault row.
 *
 * Hard rules:
 * - The body is NEVER logged. Validation errors must redact field values.
 * - The response NEVER echoes any field value.
 * - Only the authenticated user may write to their own vault row.
 *
 * See 08-credentials-and-sessions.md.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/app/(auth)/auth";
import { encrypt } from "@/lib/browser-control/credentials/vault";
import { db } from "@/lib/db";
import { platformCredential } from "@/lib/db/schema";

const BodySchema = z.object({
  platform: z.string().min(1).max(256),
  label: z.string().min(1).max(120).optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  totpSecret: z.string().optional(),
  customFields: z.record(z.string(), z.string()).optional(),
});

function deriveLabel(platform: string): string {
  const root = platform.split(".").at(-2) ?? platform;
  return root.charAt(0).toUpperCase() + root.slice(1);
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let parsed: z.infer<typeof BodySchema>;
  try {
    const json = await request.json();
    const result = BodySchema.safeParse(json);
    if (!result.success) {
      // Redact: never echo the values back. Only mention which field is malformed.
      const fields = result.error.issues.map((i) => i.path.join(".")).join(",");
      return NextResponse.json(
        { error: "Invalid body", fields },
        { status: 400 }
      );
    }
    parsed = result.data;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (
    !(parsed.username || parsed.password || parsed.totpSecret) &&
    !parsed.customFields
  ) {
    return NextResponse.json(
      { error: "At least one credential field is required" },
      { status: 400 }
    );
  }

  const bundle = {
    username: parsed.username,
    password: parsed.password,
    totpSecret: parsed.totpSecret,
    customFields: parsed.customFields,
  };

  const enc = encrypt(JSON.stringify(bundle));
  const label = parsed.label ?? deriveLabel(parsed.platform);

  await db
    .insert(platformCredential)
    .values({
      userId: session.user.id,
      platformDomain: parsed.platform,
      label,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      keyVersion: enc.keyVersion,
    })
    .onConflictDoUpdate({
      target: [platformCredential.userId, platformCredential.platformDomain],
      set: {
        label,
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        authTag: enc.authTag,
        keyVersion: enc.keyVersion,
        updatedAt: new Date(),
      },
    });

  return NextResponse.json({ ok: true });
}
