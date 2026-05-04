/**
 * Phase 7 — centralized user-facing error strings + structured error classes.
 *
 * Hard rules:
 * - Every hard-failure path produces an Error whose `.message` is the literal
 *   string the user will see in chat. No template strings with values that
 *   could leak credentials or PII.
 * - Each class carries a stable `code` string (kebab-case, machine-readable)
 *   that the chat model can reason over independently of the message wording.
 * - Future-i18n-friendly: only this file needs to change to swap copy.
 *
 * See 12-config-and-guardrails.md and 13-failure-recovery.md.
 */

export const USER_FACING_MESSAGES = {
  timeLimit:
    "Stopped: the task ran longer than allowed. Try a more specific request.",
  stepLimit:
    "Stopped: the task became too complex. Try breaking it into smaller pieces.",
  sessionDeath: "The browser session ended unexpectedly. Try again.",
  dailyQuotaTotal: "Daily limit reached. Try again tomorrow.",
  dailyQuotaTier3: "Daily limit reached. Try again tomorrow.",
  concurrentRun: "Another web-automation task is already running.",
  globalConcurrency:
    "The web-automation service is busy. Try again in a minute.",
  selfHealFailed:
    "The website changed and I couldn't recover. The workflow has been flagged for review.",
  validationFailed:
    "I completed the task but couldn't confirm it worked. Please verify.",
  credentialMissing: "I need credentials for this site to continue.",
  mfaTimeout: "Timed out waiting for the one-time code.",
  captchaTimeout: "Timed out waiting for the CAPTCHA to be solved.",
  notAuthenticated: "You must be signed in to run web-automation tasks.",
} as const;

export type UserFacingErrorCode = keyof typeof USER_FACING_MESSAGES;

export class UserFacingError extends Error {
  readonly code: UserFacingErrorCode;
  constructor(code: UserFacingErrorCode, name: string) {
    super(USER_FACING_MESSAGES[code]);
    this.code = code;
    this.name = name;
  }
}

export class ConcurrentRunError extends UserFacingError {
  readonly userId: string;
  constructor(userId: string) {
    super("concurrentRun", "ConcurrentRunError");
    this.userId = userId;
  }
}

export class DailyQuotaExceededError extends UserFacingError {
  readonly userId: string;
  readonly kind: "total" | "tier3";
  readonly current: number;
  readonly limit: number;
  constructor(
    userId: string,
    kind: "total" | "tier3",
    current: number,
    limit: number
  ) {
    super(
      kind === "tier3" ? "dailyQuotaTier3" : "dailyQuotaTotal",
      "DailyQuotaExceededError"
    );
    this.userId = userId;
    this.kind = kind;
    this.current = current;
    this.limit = limit;
  }
}

export class NotAuthenticatedError extends UserFacingError {
  constructor() {
    super("notAuthenticated", "NotAuthenticatedError");
  }
}

export class MfaPromptTimeoutError extends UserFacingError {
  constructor() {
    super("mfaTimeout", "MfaPromptTimeoutError");
  }
}

export class CaptchaPromptTimeoutError extends UserFacingError {
  constructor() {
    super("captchaTimeout", "CaptchaPromptTimeoutError");
  }
}

/**
 * Maps an arbitrary thrown Error into a stable `code` slug if it is one of
 * the known error families. Used by the catalog tool's response payload so
 * the chat model can branch on outcomes without parsing the message.
 */
export function classifyError(err: unknown): UserFacingErrorCode | null {
  if (err instanceof UserFacingError) {
    return err.code;
  }
  if (err instanceof Error) {
    if (err.name === "TimeLimitExceededError") {
      return "timeLimit";
    }
    if (err.name === "StepLimitExceededError") {
      return "stepLimit";
    }
    if (err.name === "GlobalConcurrencyExceededError") {
      return "globalConcurrency";
    }
  }
  return null;
}
