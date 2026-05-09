import "server-only";

import type { Session } from "next-auth";
import { type DispatchContext, dispatchTool } from "@/lib/agents/dispatch";
import {
  ApprovalDeniedError,
  CostCapExceededError,
  NodeFailedError,
  TaskCancelledError,
} from "@/lib/agents/errors";
import {
  type ApprovalGateNode,
  type PlanNode,
  type TaskPlan,
  toGenerations,
  validatePlan,
} from "@/lib/agents/plan-schema";
import { planTask } from "@/lib/agents/planner";
import {
  appendTaskAudit,
  createTaskStep,
  getTaskById,
  getTaskStep,
  markTaskStepRunning,
  updateTaskPlan,
  updateTaskStatus,
  updateTaskStep,
} from "@/lib/db/queries";
import { TASKS_ENABLED } from "@/lib/feature-flags";
import { publishTaskEvent } from "@/lib/streaming/channels";
import type { ToolInputFile } from "@/lib/tools/types";
import { inngest } from "../client";

/**
 * Main durable workflow. Loads the task, plans it (if not yet planned),
 * topo-sorts the DAG into generations, and runs each generation in
 * parallel with idempotent step boundaries. Catches the documented
 * error types (cancellation, denial, cost-cap, node failure) and writes
 * the corresponding terminal status + lifecycle event.
 *
 * Idempotence: every DB write inside `step.run` is either an upsert or a
 * skip-if-done check. Inngest may replay any step at any time; the
 * workflow must be safe under repeat.
 */
export const runTask = inngest.createFunction(
  {
    id: "run-task",
    concurrency: { limit: 5, key: "event.data.userId" },
    retries: 2,
    triggers: [{ event: "task.created" }],
    // Cancel mid-flight when the user clicks Cancel in the UI.
    // POST /api/tasks/[id]/cancel sends {name: "task.cancel", data:{taskId}}.
    // Without this, sending task.cancel does nothing — Inngest only knows to
    // abort if cancelOn is wired here. The CEL expression matches the cancel
    // event's taskId against the originating task.created event's taskId.
    cancelOn: [
      {
        event: "task.cancel",
        if: "async.data.taskId == event.data.taskId",
      },
    ],
  },
  async ({ event, step }) => {
    if (!TASKS_ENABLED) {
      return { skipped: true, reason: "TASKS_ENABLED=0" };
    }

    const { taskId } = event.data;

    // 1. Load
    const task = await step.run("load-task", async () => {
      const row = await getTaskById(taskId);
      if (!row) {
        throw new Error(`task ${taskId} not found`);
      }
      return row;
    });

    // 2. Plan (skip if already present)
    let plan: TaskPlan;
    if (task.plan) {
      const validated = validatePlan(task.plan);
      if (!validated.ok) {
        await fail(taskId, "plan-invalid", "stored plan failed validation");
        return { ok: false, reason: "plan-invalid" };
      }
      plan = validated.plan;
    } else {
      const planResult = await step.run("plan", async () => {
        const result = await planTask({
          goal: task.goal,
          user: { id: task.userId },
          recentFiles: extractRecentFiles(task.plan),
        });
        await updateTaskPlan({ id: taskId, plan: result.plan });
        await publishTaskEvent(taskId, {
          kind: "task-plan",
          payload: { plan: result.plan, modelId: result.routedModelId },
        });
        return result;
      });
      plan = planResult.plan;
    }

    // 3. Mark running
    await step.run("mark-running", async () => {
      await updateTaskStatus({
        id: taskId,
        status: "running",
        startedAt: new Date(),
      });
      await publishTaskEvent(taskId, {
        kind: "task-status",
        payload: { status: "running" },
      });
    });

    // 4. Execute generations
    const upstreamOutputs = new Map<string, unknown>();
    const recentFiles = extractRecentFiles(plan);
    const session: Session = {
      user: { id: task.userId, type: "regular" } as Session["user"],
      expires: "",
    };

    try {
      const generations = toGenerations(plan);
      for (const generation of generations) {
        await Promise.all(
          generation.map((node) => {
            const args: ExecuteNodeArgs = {
              taskId,
              userId: task.userId,
              node,
              plan,
              upstreamOutputs,
              recentFiles,
              session,
              step,
            };
            // Approval-gate nodes MUST NOT be wrapped in step.run — they call
            // step.waitForEvent internally, and nesting step tools inside
            // step.run prevents Inngest from completing the outer step.
            if (node.kind === "approval-gate") {
              return executeNode(args);
            }
            return step.run(`node-${node.id}`, () => executeNode(args));
          })
        );
      }
    } catch (error) {
      await handleTerminalError(taskId, error);
      return { ok: false, error: extractMsg(error) };
    }

    // 5. Finalize
    const terminalOutput = upstreamOutputs.get(plan.terminalNodeId) ?? null;
    await step.run("finalize", async () => {
      await updateTaskStatus({
        id: taskId,
        status: "completed",
        completedAt: new Date(),
      });
      await publishTaskEvent(taskId, {
        kind: "task-completed",
        payload: { result: terminalOutput },
      });
    });

    return { ok: true };
  }
);

type ExecuteNodeArgs = {
  taskId: string;
  userId: string;
  node: PlanNode;
  plan: TaskPlan;
  upstreamOutputs: Map<string, unknown>;
  recentFiles: ToolInputFile[];
  session: Session;
  // Inngest step from the parent function. Typed loosely because Inngest's
  // step types are heavy and not exported in the shape we need here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  step: any;
};

async function executeNode(args: ExecuteNodeArgs): Promise<void> {
  const { taskId, node, plan, upstreamOutputs, session, step } = args;

  // Skip if already done (replay safety).
  const existing = await getTaskStep(taskId, node.id);
  if (existing?.status === "done" || existing?.status === "skipped") {
    if (existing.output !== null && existing.output !== undefined) {
      upstreamOutputs.set(node.id, existing.output);
    }
    return;
  }

  // Approval-gate executeNode runs OUTSIDE of step.run (because waitForEvent
  // can't nest under step.run). That means the body re-executes verbatim on
  // every Inngest invocation. Without this guard, every replay would create a
  // duplicate task-step-started ledger row and bump attemptCount. Skip the
  // init side effects if we've already published them on a previous attempt.
  const alreadyStarted = existing?.status === "running";
  if (!alreadyStarted) {
    // Create / mark running.
    await createTaskStep({
      taskId,
      nodeId: node.id,
      kind: node.kind,
      toolId: node.kind === "tool" ? node.toolId : undefined,
    });
    await markTaskStepRunning(taskId, node.id);
    await publishTaskEvent(taskId, {
      kind: "task-step-started",
      payload: { nodeId: node.id, kind: node.kind, title: node.title },
    });
  }

  // Per-node abort signal — derived; future work plumbs cost-cap and
  // cancel into the same controller for runtime aborts inside long
  // tools.
  const controller = new AbortController();
  const dispatchContext: DispatchContext = {
    taskId,
    userId: args.userId,
    recentFiles: args.recentFiles,
    signal: controller.signal,
  };

  try {
    const output = await runNode({
      node,
      plan,
      upstreamOutputs,
      dispatchContext,
      session,
      step,
    });

    upstreamOutputs.set(node.id, output ?? null);
    await updateTaskStep({
      taskId,
      nodeId: node.id,
      status: "done",
      output: output ?? null,
      completedAt: new Date(),
    });
    await publishTaskEvent(taskId, {
      kind: "task-step-completed",
      payload: { nodeId: node.id, output: output ?? null },
    });
  } catch (error) {
    const failurePolicy = nodeFailurePolicy(node);
    await updateTaskStep({
      taskId,
      nodeId: node.id,
      status: "failed",
      error: extractMsg(error),
      completedAt: new Date(),
    });
    await publishTaskEvent(taskId, {
      kind: "task-step-completed",
      payload: { nodeId: node.id, error: extractMsg(error), status: "failed" },
    });
    if (
      error instanceof TaskCancelledError ||
      error instanceof ApprovalDeniedError ||
      error instanceof CostCapExceededError
    ) {
      throw error;
    }
    if (failurePolicy === "continue-with-null") {
      upstreamOutputs.set(node.id, null);
      return;
    }
    throw new NodeFailedError({
      taskId,
      nodeId: node.id,
      cause: error,
    });
  }
}

async function runNode(args: {
  node: PlanNode;
  plan: TaskPlan;
  upstreamOutputs: Map<string, unknown>;
  dispatchContext: DispatchContext;
  session: Session;
  step: ExecuteNodeArgs["step"];
}): Promise<unknown> {
  const { node, plan, upstreamOutputs, dispatchContext, session, step } = args;

  switch (node.kind) {
    case "tool":
      return dispatchTool({
        taskId: dispatchContext.taskId,
        node,
        plan,
        upstreamOutputs,
        context: dispatchContext,
        session,
      });

    case "approval-gate":
      return runApprovalGate(node, dispatchContext.taskId, step);

    case "subagent": {
      const subagentMod = await import("./dispatchSubagent");
      return subagentMod.runSubagentInline({
        taskId: dispatchContext.taskId,
        userId: dispatchContext.userId,
        node,
        upstreamOutputs,
        recentFiles: dispatchContext.recentFiles,
        session,
        signal: dispatchContext.signal,
        plan,
      });
    }

    case "synthesize": {
      const subagentMod = await import("./dispatchSubagent");
      return subagentMod.runSynthesizerInline({
        taskId: dispatchContext.taskId,
        node,
        upstreamOutputs,
        plan,
        signal: dispatchContext.signal,
      });
    }
  }
}

async function runApprovalGate(
  node: ApprovalGateNode,
  taskId: string,
  step: ExecuteNodeArgs["step"]
): Promise<unknown> {
  // Wrap the awaiting_approval announcement in step.run so it only fires once
  // even though the surrounding executeNode body re-runs on every Inngest
  // replay. step.waitForEvent below is the durable checkpoint that gates the
  // resume; everything before it must be memoized to stay idempotent.
  await step.run(`gate-init-${node.id}`, async () => {
    await updateTaskStatus({
      id: taskId,
      status: "awaiting_approval",
    });
    await publishTaskEvent(taskId, {
      kind: "task-status",
      payload: {
        status: "awaiting_approval",
        gate: {
          nodeId: node.id,
          guardsNodeId: node.guardsNodeId,
          rationale: node.rationale,
          summary: node.summary,
          tier: node.tier,
        },
      },
    });
  });

  // Inngest `if` is a CEL expression; single-quoted string literals match the
  // CEL spec most reliably across Inngest server versions. Embedding double
  // quotes here previously worked in dev but failed on some setups — switch
  // to single quotes to be safe.
  const decision = await step.waitForEvent(`approval-${node.id}`, {
    event: "task.resume",
    timeout: "30d",
    if: `event.data.taskId == '${taskId}'`,
  });

  if (!decision) {
    throw new TaskCancelledError(taskId);
  }
  if (decision.data.approved !== true) {
    throw new ApprovalDeniedError({ taskId, nodeId: node.id });
  }

  // Same memoization trick: this fires after waitForEvent returns, but the
  // outer executeNode body is not wrapped in step.run, so we must guard the
  // status flip too.
  await step.run(`gate-resume-${node.id}`, async () => {
    await updateTaskStatus({ id: taskId, status: "running" });
    await publishTaskEvent(taskId, {
      kind: "task-status",
      payload: { status: "running" },
    });
  });
  return { approved: true };
}

function nodeFailurePolicy(node: PlanNode): "fail-task" | "continue-with-null" {
  if (node.kind === "tool" || node.kind === "subagent") {
    return node.onFailure;
  }
  return "fail-task";
}

async function fail(
  taskId: string,
  reason: string,
  message: string
): Promise<void> {
  await updateTaskStatus({
    id: taskId,
    status: "failed",
    error: message,
    completedAt: new Date(),
  });
  await publishTaskEvent(taskId, {
    kind: "task-failed",
    payload: { reason, message },
  });
}

async function handleTerminalError(
  taskId: string,
  error: unknown
): Promise<void> {
  if (error instanceof TaskCancelledError) {
    await updateTaskStatus({
      id: taskId,
      status: "cancelled",
      error: "cancelled",
      completedAt: new Date(),
    });
    await publishTaskEvent(taskId, {
      kind: "task-failed",
      payload: { reason: "cancelled" },
    });
    return;
  }
  if (error instanceof ApprovalDeniedError) {
    await appendTaskAudit({
      taskId,
      kind: "deny",
      payload: { nodeId: error.nodeId },
    });
    await updateTaskStatus({
      id: taskId,
      status: "cancelled",
      error: "denied",
      completedAt: new Date(),
    });
    await publishTaskEvent(taskId, {
      kind: "task-failed",
      payload: { reason: "denied", nodeId: error.nodeId },
    });
    return;
  }
  if (error instanceof CostCapExceededError) {
    await fail(taskId, error.reason, "cost-cap-exceeded");
    return;
  }
  if (error instanceof NodeFailedError) {
    await fail(taskId, "node-failed", `node ${error.nodeId} failed: ${extractMsg(error.cause)}`);
    return;
  }
  await fail(taskId, "unknown", extractMsg(error));
}

function extractMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function extractRecentFiles(plan: unknown): ToolInputFile[] {
  if (typeof plan !== "object" || plan === null) {
    return [];
  }
  const meta = (plan as Record<string, unknown>).metadata;
  if (typeof meta !== "object" || meta === null) {
    return [];
  }
  const rf = (meta as Record<string, unknown>).recentFiles;
  if (!Array.isArray(rf)) {
    return [];
  }
  return rf
    .filter(
      (f): f is ToolInputFile =>
        typeof f === "object" &&
        f !== null &&
        typeof (f as ToolInputFile).name === "string" &&
        typeof (f as ToolInputFile).url === "string" &&
        typeof (f as ToolInputFile).mediaType === "string"
    )
    .map((f) => ({ name: f.name, url: f.url, mediaType: f.mediaType }));
}

// Internal exports for tests.
export const __internal = {
  extractRecentFiles,
  nodeFailurePolicy,
};
