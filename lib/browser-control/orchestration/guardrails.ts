import { config } from "@/lib/browser-control/config";

/**
 * Per-run watchdog enforcing wall-clock duration and step count limits
 * configured in lib/browser-control/config.ts.
 *
 * The orchestrator calls assertCanAct() before every browser interaction.
 * If a limit is exceeded, an error is thrown so the agent loop exits cleanly.
 */
export class Guardrails {
  private readonly startedAt = Date.now();
  private steps = 0;
  private completed = false;
  private failReason: string | null = null;

  assertCanAct(): void {
    if (this.completed) {
      throw new Error("Workflow already completed — cannot act.");
    }
    if (this.failReason !== null) {
      throw new Error(this.failReason);
    }
    const elapsed = Date.now() - this.startedAt;
    if (elapsed > config.tier3MaxDurationMs) {
      throw new TimeLimitExceededError();
    }
    if (this.steps >= config.tier3MaxSteps) {
      throw new StepLimitExceededError();
    }
    this.steps++;
  }

  assertCanCallSubTool(_toolId: string): void {
    // Sub-tool calls do not count against the step budget (they have their
    // own internal quotas). Only time limit applies.
    if (Date.now() - this.startedAt > config.tier3MaxDurationMs) {
      throw new TimeLimitExceededError();
    }
  }

  signalComplete(): void {
    this.completed = true;
  }

  signalFail(reason: string): void {
    this.failReason = reason;
  }

  isDone(): boolean {
    return this.completed || this.failReason !== null;
  }

  getFailReason(): string | null {
    return this.failReason;
  }

  isCompleted(): boolean {
    return this.completed;
  }

  getStepCount(): number {
    return this.steps;
  }

  getElapsedMs(): number {
    return Date.now() - this.startedAt;
  }
}

export class TimeLimitExceededError extends Error {
  constructor() {
    super(
      "The task ran longer than expected and was stopped. You can try again with a more specific request."
    );
    this.name = "TimeLimitExceededError";
  }
}

export class StepLimitExceededError extends Error {
  constructor() {
    super("The task became too complex. Try breaking it into smaller pieces.");
    this.name = "StepLimitExceededError";
  }
}
