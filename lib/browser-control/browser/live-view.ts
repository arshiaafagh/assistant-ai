import { Browserbase } from "@browserbasehq/sdk";
import { config } from "@/lib/browser-control/config";

/**
 * Fetches the Browserbase live-view URL for an active session.
 * Returns an iframe-embeddable URL that streams the real-time browser view.
 */
export async function getLiveViewUrl(sessionId: string): Promise<string> {
  const bb = new Browserbase({ apiKey: config.browserbaseApiKey });
  const liveView = await bb.sessions.debug(sessionId);
  return liveView.debuggerFullscreenUrl;
}
