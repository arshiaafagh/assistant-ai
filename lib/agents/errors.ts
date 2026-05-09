/**
 * Thrown by `recordModelUsage` when a bump would push the task above its
 * own `maxCostUsdMicros` cap or above the per-user daily cap. `runTask`
 * catches this and transitions the task to `failed` with the matching
 * `task-failed` event reason.
 */
export class CostCapExceededError extends Error {
  readonly reason: "cost-cap" | "user-cap";
  readonly taskId: string;
  readonly currentMicros: number;
  readonly capMicros: number;

  constructor(args: {
    reason: "cost-cap" | "user-cap";
    taskId: string;
    currentMicros: number;
    capMicros: number;
  }) {
    super(
      `cost-cap-exceeded: ${args.reason} task=${args.taskId} current=${args.currentMicros} cap=${args.capMicros}`
    );
    this.name = "CostCapExceededError";
    this.reason = args.reason;
    this.taskId = args.taskId;
    this.currentMicros = args.currentMicros;
    this.capMicros = args.capMicros;
  }
}

/**
 * Thrown by an approval-gate step when the user denies. `runTask` catches
 * this and transitions the task to `cancelled` with `error: "denied"`.
 */
export class ApprovalDeniedError extends Error {
  readonly taskId: string;
  readonly nodeId: string;
  constructor(args: { taskId: string; nodeId: string }) {
    super(`approval-denied task=${args.taskId} node=${args.nodeId}`);
    this.name = "ApprovalDeniedError";
    this.taskId = args.taskId;
    this.nodeId = args.nodeId;
  }
}

/**
 * Thrown when `task.cancel` arrives mid-flight. Caller transitions the
 * task to `cancelled`.
 */
export class TaskCancelledError extends Error {
  readonly taskId: string;
  constructor(taskId: string) {
    super(`task-cancelled task=${taskId}`);
    this.name = "TaskCancelledError";
    this.taskId = taskId;
  }
}

/**
 * Thrown when a node's terminal failure (after retries) propagates with
 * `onFailure: "fail-task"`.
 */
export class NodeFailedError extends Error {
  readonly taskId: string;
  readonly nodeId: string;
  readonly cause: unknown;
  constructor(args: { taskId: string; nodeId: string; cause: unknown }) {
    super(
      `node-failed task=${args.taskId} node=${args.nodeId}: ${
        args.cause instanceof Error ? args.cause.message : String(args.cause)
      }`
    );
    this.name = "NodeFailedError";
    this.taskId = args.taskId;
    this.nodeId = args.nodeId;
    this.cause = args.cause;
  }
}
