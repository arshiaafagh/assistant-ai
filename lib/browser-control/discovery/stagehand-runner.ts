import type { V3 } from "@browserbasehq/stagehand";
import { getLiveViewUrl } from "@/lib/browser-control/browser/live-view";
import { config } from "@/lib/browser-control/config";

export type StagehandSession = {
  stagehand: V3;
  sessionId: string;
  liveViewUrl: string;
};

/**
 * Creates a fresh Stagehand V3 session connected to Browserbase.
 *
 * Called from the discovery flow when a new Tier 3 run starts.
 * The caller is responsible for closing the session via stagehand.close().
 */
export async function createStagehandSession(args: {
  userId: string;
  initialUrl?: string;
}): Promise<StagehandSession> {
  const { V3 } = await import("@browserbasehq/stagehand");

  const stagehand = new V3({
    env: "BROWSERBASE",
    apiKey: config.browserbaseApiKey,
    projectId: config.browserbaseProjectId,
    // Use the Anthropic API key directly instead of Browserbase's server API,
    // which has its own plan/quota that may expire independently.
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
      `Stagehand init failed for user ${args.userId} — no session id`
    );
  }

  if (args.initialUrl) {
    const page = stagehand.context.activePage();
    if (!page) {
      throw new Error(
        `Stagehand init failed for user ${args.userId} — no active page after init`
      );
    }
    await page.goto(args.initialUrl, { waitUntil: "load" });
  }

  const liveViewUrl = await getLiveViewUrl(sessionId);

  return { stagehand, sessionId, liveViewUrl };
}
