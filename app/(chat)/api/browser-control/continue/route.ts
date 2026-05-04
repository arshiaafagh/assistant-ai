/**
 * POST /api/browser-control/continue
 *
 * Signal that the user has completed an in-iframe action (CAPTCHA solved,
 * cookie banner accepted, etc.) and the run should resume. Consumed by the
 * orchestrator's `request_user_action` tool and by Tier 2 replay's CAPTCHA
 * detector.
 *
 * See 13-failure-recovery.md.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/app/(auth)/auth";
import { signalContinue } from "@/lib/browser-control/orchestration/pending-events";

const BodySchema = z.object({
  runId: z.string().min(1),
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

  signalContinue(parsed.runId);

  return NextResponse.json({ ok: true });
}
