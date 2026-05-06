/**
 * Server-side feature flags. All values are resolved at request time from env vars.
 * Never import this on the client — it reads process.env directly.
 */

/** Master switch for the durable task system (Inngest, DAG orchestrator, scheduler). */
export const TASKS_ENABLED = process.env.TASKS_ENABLED === "1";

/**
 * Opt-in to include Claude Opus 4.7 in the server-side model routing catalog.
 * Excluded by default to keep cost tiers predictable.
 * Set ALLOW_OPUS=1 to unlock for premium use cases.
 */
export const ALLOW_OPUS = process.env.ALLOW_OPUS === "1";
