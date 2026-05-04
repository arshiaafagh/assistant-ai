/**
 * Phase 7 — in-process pending-events bus.
 *
 * Used to deliver:
 *   - MFA / one-time codes submitted by the user → consumed by the
 *     `request_user_code` orchestrator tool and by Tier 2 replay's
 *     `credential_fill` (field=totp, no stored secret).
 *   - User-action "Continue" signals (CAPTCHA solved, manual intervention
 *     finished) → consumed by `request_user_action` and Tier 2 replay's
 *     CAPTCHA detector.
 *
 * Storage is a module-scoped Map keyed by run id. Runs are bound to a single
 * Vercel function instance for their entire duration (the catalog tool
 * runs on a single Function invocation), so this is safe within v1.
 *
 * Hard rule: codes go IN via the API route, OUT into the credential injector,
 * and are deleted from the map immediately. They do NOT round-trip through
 * any Mastra tool result, agent prompt, log line, or progress event.
 *
 * If we later split the request handlers across Functions we'll move this
 * to a short-lived Postgres table or Upstash Redis.
 */

const pendingCodes = new Map<string, string>();
const pendingContinues = new Set<string>();

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const POLL_INTERVAL_MS = 750;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

// ── One-time codes ───────────────────────────────────────────────────────────

/**
 * Push a code into the pending-codes bus. Called by the API route after
 * the user submits the form. The code is only readable once — the next
 * `consumeOneTimeCode(runId)` call clears it from the map.
 */
export function pushOneTimeCode(runId: string, code: string): void {
  pendingCodes.set(runId, code);
}

/**
 * Block until a one-time code arrives for the given run id, then consume it.
 * Returns the code string. The caller MUST inject it directly into the page
 * and never log/return/echo it.
 *
 * Throws after `timeoutMs` (default 5 min).
 */
export function consumeOneTimeCode(args: {
  runId: string;
  timeoutMs?: number;
}): Promise<string> {
  const { runId, timeoutMs = DEFAULT_TIMEOUT_MS } = args;
  const deadline = Date.now() + timeoutMs;

  const tryConsume = (): string | null => {
    const code = pendingCodes.get(runId);
    if (code !== undefined) {
      pendingCodes.delete(runId);
      return code;
    }
    return null;
  };

  const loop = async (): Promise<string> => {
    const code = tryConsume();
    if (code !== null) {
      return code;
    }
    if (Date.now() >= deadline) {
      throw new Error("MFA prompt timed out");
    }
    await sleep(POLL_INTERVAL_MS);
    return loop();
  };

  return loop();
}

/**
 * Cancel any pending code waiter for a run. Called on run teardown so a
 * stale code submitted after the run ended is not silently retained.
 */
export function clearOneTimeCode(runId: string): void {
  pendingCodes.delete(runId);
}

// ── Continue signals ─────────────────────────────────────────────────────────

export function signalContinue(runId: string): void {
  pendingContinues.add(runId);
}

/**
 * Block until a continue signal arrives for the given run id.
 *
 * Throws after `timeoutMs` (default 5 min).
 */
export async function awaitContinue(args: {
  runId: string;
  timeoutMs?: number;
}): Promise<void> {
  const { runId, timeoutMs = DEFAULT_TIMEOUT_MS } = args;
  const deadline = Date.now() + timeoutMs;

  const loop = async (): Promise<void> => {
    if (pendingContinues.has(runId)) {
      pendingContinues.delete(runId);
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error("User-action prompt timed out");
    }
    await sleep(POLL_INTERVAL_MS);
    return loop();
  };

  await loop();
}

export function clearContinue(runId: string): void {
  pendingContinues.delete(runId);
}

/**
 * Best-effort cleanup at the end of a run. Drops any signals associated
 * with the run id.
 */
export function clearRun(runId: string): void {
  clearOneTimeCode(runId);
  clearContinue(runId);
}
