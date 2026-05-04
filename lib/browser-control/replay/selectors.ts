/**
 * Selector resolution with ordered fallbacks.
 *
 * Uses minimal type interfaces compatible with stagehand's Page and Locator,
 * which have a slightly different API surface than @playwright/test's Page.
 *
 * When the primary selector doesn't attach in time, the engine cycles through
 * fallbacks before declaring failure.
 *
 * SelectorNotFoundError signals a self-heal trigger — see 05-tier-2-replay.md.
 */

import { config } from "@/lib/browser-control/config";

/** Minimal page interface compatible with stagehand's Page. */
export type BrowserPage = {
  goto(
    url: string,
    options?: {
      waitUntil?: "load" | "domcontentloaded" | "networkidle";
      timeoutMs?: number;
    }
  ): Promise<unknown>;
  locator(selector: string): BrowserLocator;
  waitForSelector(
    selector: string,
    options?: {
      state?: "attached" | "detached" | "visible" | "hidden";
      timeout?: number;
    }
  ): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  url(): string;
};

/** Minimal locator interface compatible with stagehand's Locator. */
export type BrowserLocator = {
  click(options?: unknown): Promise<void>;
  fill(value: string): Promise<void>;
  selectOption(values: string | string[]): Promise<unknown>;
  setInputFiles(files: string | string[]): Promise<void>;
  isVisible(): Promise<boolean>;
  textContent(): Promise<string | null>;
};

export class SelectorNotFoundError extends Error {
  readonly primary: string;
  readonly fallbacks: string[];

  constructor(primary: string, fallbacks: string[]) {
    const tried = [primary, ...fallbacks].join(", ");
    super(`No element matched any selector: ${tried}`);
    this.name = "SelectorNotFoundError";
    this.primary = primary;
    this.fallbacks = fallbacks;
  }
}

export class AssertionFailedError extends Error {
  constructor(detail: string) {
    super(`Assertion failed: ${detail}`);
    this.name = "AssertionFailedError";
  }
}

export class ReplayTimeoutError extends Error {
  constructor() {
    super(
      `Replay exceeded the maximum allowed duration (${config.tier2MaxDurationMs / 1000}s).`
    );
    this.name = "ReplayTimeoutError";
  }
}

/**
 * Resolves the first selector (primary then fallbacks) that has a matching
 * attached element. Uses page.waitForSelector for compatibility with stagehand.
 * Throws SelectorNotFoundError if none match (the self-heal trigger).
 */
export async function resolveSelector(
  page: BrowserPage,
  selector: { primary: string; fallbacks: string[] }
): Promise<BrowserLocator> {
  const candidates = [selector.primary, ...selector.fallbacks];

  const tryCandidate = async (sel: string): Promise<BrowserLocator | null> => {
    try {
      const found = await page.waitForSelector(sel, {
        state: "attached",
        timeout: 2000,
      });
      if (found) {
        return page.locator(sel);
      }
      return null;
    } catch {
      return null;
    }
  };

  const results = await Promise.all(candidates.map(tryCandidate));
  const matched = results.find((r) => r !== null);

  if (matched) {
    return matched;
  }
  throw new SelectorNotFoundError(selector.primary, selector.fallbacks);
}
