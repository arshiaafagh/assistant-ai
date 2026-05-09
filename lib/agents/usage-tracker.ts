import "server-only";

import type { ModelUsage } from "@/lib/ai/model-router";
import {
  appendTaskAudit,
  bumpTaskStepUsage,
  bumpTaskUsage,
  getTaskById,
  sumUserDailyCostMicros,
} from "@/lib/db/queries";
import { CostCapExceededError } from "./errors";

export { CostCapExceededError } from "./errors";

/**
 * Per-million-token pricing snapshot, in USD micros (1 micro = $0.000001).
 *
 * These are gateway list prices used to compute a *rough* spend figure for
 * cost capping and observability. They drift over time — we don't try to be
 * cent-accurate. Source-of-truth is the gateway invoice; this is for caps.
 *
 * TODO(pricing-refresh): wire a periodic refresh against the gateway
 * pricing API. Until then, caps are approximate and deliberately
 * conservative.
 */
const MODEL_PRICE_PER_M_TOKENS: Record<
  string,
  { input: number; output: number }
> = {
  "moonshotai/kimi-k2.5": { input: 600_000, output: 2_500_000 },
  "mistral/mistral-small": { input: 200_000, output: 600_000 },
  "mistral/mistral-small-latest": { input: 200_000, output: 600_000 },
  "mistral/codestral": { input: 300_000, output: 900_000 },
  "deepseek/deepseek-v3.2": { input: 280_000, output: 420_000 },
  "openai/gpt-oss-20b": { input: 100_000, output: 300_000 },
  "openai/gpt-oss-120b": { input: 250_000, output: 750_000 },
  "xai/grok-4.1-fast-non-reasoning": { input: 200_000, output: 500_000 },
  "claude-sonnet-4-6": { input: 3_000_000, output: 15_000_000 },
  "claude-opus-4-7": { input: 15_000_000, output: 75_000_000 },
};

const FALLBACK_PRICE_PER_M_TOKENS = { input: 1_000_000, output: 3_000_000 };

const DEFAULT_TASK_CAP_MICROS = 50_000;
const DEFAULT_USER_DAILY_CAP_MICROS = 5_000_000;

function readEnvInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n) || n <= 0) {
    return fallback;
  }
  return n;
}

function getDefaultTaskCapMicros(): number {
  return readEnvInt("TASK_DEFAULT_MAX_COST_MICROS", DEFAULT_TASK_CAP_MICROS);
}

function getUserDailyCapMicros(): number {
  return readEnvInt(
    "USER_DEFAULT_DAILY_CAP_MICROS",
    DEFAULT_USER_DAILY_CAP_MICROS
  );
}

function estimateCostMicros({
  modelId,
  usage,
}: {
  modelId: string;
  usage: ModelUsage;
}): number {
  const price =
    MODEL_PRICE_PER_M_TOKENS[modelId] ?? FALLBACK_PRICE_PER_M_TOKENS;
  const input = (usage.promptTokens * price.input) / 1_000_000;
  const output = (usage.completionTokens * price.output) / 1_000_000;
  return Math.round(input + output);
}

export type RecordModelUsageInput = {
  taskId?: string;
  taskStepId?: { taskId: string; nodeId: string };
  modelId: string;
  usage: ModelUsage;
};

/**
 * Record token + cost usage from a single model invocation.
 *
 * Per PLAN.md §3.6.2:
 *   1. Estimates cost via the embedded pricing table (best-effort).
 *   2. Reads the task's `maxCostUsdMicros` and the user's daily cap.
 *   3. If the bump would push past either cap, throws
 *      `CostCapExceededError` BEFORE writing the bump (no overage).
 *      An audit row of kind `cost-cap-hit` is written first.
 *   4. Otherwise atomically increments task + step counters.
 *
 * `runTask` catches `CostCapExceededError` to mark the task `failed` with
 * `error: "cost-cap-exceeded"` and emit `task-failed { reason }`.
 */
export async function recordModelUsage(
  input: RecordModelUsageInput
): Promise<void> {
  const { taskId, taskStepId, modelId, usage } = input;
  if (!taskId) {
    return;
  }
  if (usage.promptTokens === 0 && usage.completionTokens === 0) {
    return;
  }

  const costUsdMicros = estimateCostMicros({ modelId, usage });

  // Pre-flight cap check. We read the current task row + today's usage,
  // then compare against the *projected* total after this bump. If either
  // cap would be breached, we audit + throw and DO NOT bump.
  await assertCostCapNotExceeded({
    taskId,
    additionalCostMicros: costUsdMicros,
    modelId,
  });

  const writes: Promise<unknown>[] = [
    bumpTaskUsage({
      taskId,
      tokensInput: usage.promptTokens,
      tokensOutput: usage.completionTokens,
      costUsdMicros,
    }),
  ];

  if (taskStepId) {
    writes.push(
      bumpTaskStepUsage({
        taskId: taskStepId.taskId,
        nodeId: taskStepId.nodeId,
        tokensInput: usage.promptTokens,
        tokensOutput: usage.completionTokens,
        costUsdMicros,
      })
    );
  }

  await Promise.all(writes);
}

/**
 * Pre-flight cap check. Used both by `recordModelUsage` (before each
 * bump) and by `runTask` before dispatching an expensive node.
 */
export async function assertCostCapNotExceeded(args: {
  taskId: string;
  additionalCostMicros: number;
  modelId?: string;
}): Promise<void> {
  const task = await getTaskById(args.taskId);
  if (!task) {
    return;
  }

  const taskCap = task.maxCostUsdMicros ?? getDefaultTaskCapMicros();
  const projectedTaskTotal =
    (task.costUsdMicros ?? 0) + args.additionalCostMicros;

  if (projectedTaskTotal > taskCap) {
    await safeAuditCostCapHit({
      taskId: args.taskId,
      reason: "cost-cap",
      currentMicros: projectedTaskTotal,
      capMicros: taskCap,
      modelId: args.modelId,
    });
    throw new CostCapExceededError({
      reason: "cost-cap",
      taskId: args.taskId,
      currentMicros: projectedTaskTotal,
      capMicros: taskCap,
    });
  }

  const userDailyCap = getUserDailyCapMicros();
  const todaySpent = await sumUserDailyCostMicros(task.userId, new Date());
  const projectedUserTotal = todaySpent + args.additionalCostMicros;

  if (projectedUserTotal > userDailyCap) {
    await safeAuditCostCapHit({
      taskId: args.taskId,
      reason: "user-cap",
      currentMicros: projectedUserTotal,
      capMicros: userDailyCap,
      modelId: args.modelId,
    });
    throw new CostCapExceededError({
      reason: "user-cap",
      taskId: args.taskId,
      currentMicros: projectedUserTotal,
      capMicros: userDailyCap,
    });
  }
}

async function safeAuditCostCapHit(payload: {
  taskId: string;
  reason: "cost-cap" | "user-cap";
  currentMicros: number;
  capMicros: number;
  modelId?: string;
}): Promise<void> {
  try {
    await appendTaskAudit({
      taskId: payload.taskId,
      kind: "cost-cap-hit",
      payload,
    });
  } catch {
    // Audit is best-effort; we still want the throw to propagate.
  }
}

