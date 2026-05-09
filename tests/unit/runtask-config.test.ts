import { describe, expect, it } from "vitest";
import { runTask } from "@/lib/inngest/functions/runTask";

// These tests pin the Inngest function configuration so the marquee P4 flows
// (cancel mid-flight, approval-gate resume) can't silently regress. Without
// `cancelOn`, sending `task.cancel` is a no-op even though the API route
// dispatches the event correctly.
describe("runTask Inngest function config", () => {
  it("declares a cancelOn entry that matches task.cancel by taskId", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const opts = (runTask as any).opts as {
      cancelOn?: Array<{ event: string; if?: string }>;
    };
    expect(opts.cancelOn).toBeDefined();
    expect(opts.cancelOn).toHaveLength(1);
    expect(opts.cancelOn?.[0]?.event).toBe("task.cancel");
    // Must reference both event (originating task.created) and async
    // (incoming cancel event) — Inngest's CEL grammar.
    expect(opts.cancelOn?.[0]?.if).toContain("event.data.taskId");
    expect(opts.cancelOn?.[0]?.if).toContain("async.data.taskId");
  });

  it("triggers on task.created", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const opts = (runTask as any).opts as {
      triggers: Array<{ event: string }>;
    };
    expect(opts.triggers?.[0]?.event).toBe("task.created");
  });
});
