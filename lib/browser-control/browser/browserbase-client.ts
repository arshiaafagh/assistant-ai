import { config } from "@/lib/browser-control/config";
import { getLiveViewUrl } from "./live-view";

export type BrowserbaseSession = {
  id: string;
  liveViewUrl: string;
  /** Stagehand instance — held for teardown and page interaction. */
  stagehand: import("@browserbasehq/stagehand").V3;
};

// Process-local active session counter.
// Approximate in multi-instance deployments — see config/guardrails docs.
let activeSessions = 0;

/**
 * Creates a new Browserbase session via Stagehand and returns a session object.
 * Enforces the global concurrency soft cap from config.ts.
 *
 * The caller is responsible for calling teardownSession in a finally block.
 */
export async function setupSession(_args: {
  userId: string;
}): Promise<BrowserbaseSession> {
  if (activeSessions >= config.maxGlobalConcurrent) {
    throw new GlobalConcurrencyExceededError();
  }

  activeSessions++;

  try {
    const { V3 } = await import("@browserbasehq/stagehand");

    const stagehand = new V3({
      env: "BROWSERBASE",
      apiKey: config.browserbaseApiKey,
      projectId: config.browserbaseProjectId,
      disableAPI: true,
      model: {
        modelName: config.tier3ModelName,
        apiKey: config.anthropicApiKey,
      },
    });

    await stagehand.init();

    const sessionId = stagehand.browserbaseSessionID;
    if (!sessionId) {
      throw new Error(
        "Browserbase session did not initialize — no session id returned"
      );
    }

    const liveViewUrl = await getLiveViewUrl(sessionId);

    return { id: sessionId, liveViewUrl, stagehand };
  } catch (error) {
    activeSessions--;
    throw error;
  }
}

/**
 * Closes a Browserbase session and decrements the active session counter.
 * Always call this in a finally block after setupSession.
 */
export async function teardownSession(
  session: BrowserbaseSession
): Promise<void> {
  try {
    await session.stagehand.close();
  } finally {
    activeSessions--;
  }
}

// ── Error types ─────────────────────────────────────────────────────────────

export class GlobalConcurrencyExceededError extends Error {
  constructor() {
    super("The web-automation service is busy. Try again in a minute.");
    this.name = "GlobalConcurrencyExceededError";
  }
}
