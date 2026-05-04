/**
 * Playwright attachment utilities.
 *
 * Thin helpers for working with Playwright pages obtained from Stagehand.
 * In Phase 1 these are trivial; expanded in later phases for session
 * cookie restore/persist.
 */

/**
 * Extracts the primary domain (e.g. "news.ycombinator.com") from a full URL.
 * Returns null if the URL is malformed or empty.
 */
export function extractPrimaryDomain(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.hostname;
  } catch {
    return null;
  }
}
