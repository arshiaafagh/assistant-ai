/**
 * POST /api/browser-control/mfa-code
 *
 * Submit a one-time code (MFA / SMS / authenticator) for an in-flight
 * web-automation run. The code is pushed to the in-process pending-events
 * bus; the orchestrator's `request_user_code` tool (or Tier 2 replay's
 * credential_fill fallback) consumes it and injects it directly into the
 * page via raw page.fill().
 *
 * Hard rules:
 * - The body is NEVER logged.
 * - The code is NEVER persisted to the DB.
 * - Validation errors mention only field paths, never values.
 *
 * See 13-failure-recovery.md.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/app/(auth)/auth";
import { pushOneTimeCode } from "@/lib/browser-control/orchestration/pending-events";

const BodySchema = z.object({
  runId: z.string().min(1),
  code: z.string().min(1).max(64),
});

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

  pushOneTimeCode(parsed.runId, parsed.code);

  return NextResponse.json({ ok: true });
}
