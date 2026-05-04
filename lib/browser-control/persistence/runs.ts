import { db } from "@/lib/db";
import { workflowRun } from "@/lib/db/schema";

export type RecordRunArgs = {
  workflowId?: string | null;
  userId: string;
  chatId?: string | null;
  tier: "1" | "2" | "3";
  outcome:
    | "success"
    | "failed"
    | "self-healed"
    | "aborted"
    | "validation-failed";
  goal: string;
  browserbaseSessionId?: string | null;
  durationMs?: number | null;
  errorSummary?: string | null;
  failedStepIndex?: number | null;
};

/**
 * Writes a WorkflowRun row. Called at the end of every run regardless of outcome.
 * This gives us observability and feeds the trust-promotion system (Phase 2+).
 */
export async function recordRun(args: RecordRunArgs): Promise<string> {
  const [row] = await db
    .insert(workflowRun)
    .values({
      workflowId: args.workflowId ?? undefined,
      userId: args.userId,
      chatId: args.chatId ?? undefined,
      tier: args.tier,
      outcome: args.outcome,
      goal: args.goal,
      browserbaseSessionId: args.browserbaseSessionId ?? undefined,
      durationMs: args.durationMs ?? undefined,
      errorSummary: args.errorSummary ?? undefined,
      failedStepIndex: args.failedStepIndex ?? undefined,
    })
    .returning({ id: workflowRun.id });

  return row.id;
}
