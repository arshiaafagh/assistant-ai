/**
 * LinkedIn — search people and return the first profile result.
 *
 * Phase 6 reference workflow. Read-only by design (no posting, no messages,
 * no connection requests) — surfaces the contract without doing anything
 * destructive while we still don't have a write-side acceptance harness.
 *
 * If you extend LinkedIn with a write workflow (profile update, post, etc.),
 * write it as a SEPARATE file with a stricter intent matcher. Do not add
 * write actions here.
 *
 * Auth model:
 *   - Reuses any persisted PlatformSession cookies set up by the Tier 1 caller.
 *   - If the page lands on the login form, fills credentials from the vault
 *     via the credential injector. The vault entry must be stored under
 *     platformDomain "linkedin.com".
 */

import { z } from "zod";
import { defineHandAuthoredWorkflow } from "@/lib/browser-control/hand-authored/types";

const inputSchema = z.object({
  searchQuery: z.string().min(1),
});

const PLATFORM_DOMAIN = "linkedin.com";
const FEED_URL_RE = /linkedin\.com\/(feed|in|search)/u;
const LOGIN_URL_RE = /linkedin\.com\/(login|checkpoint|uas)/u;

export const linkedinSearchPeopleWorkflow = defineHandAuthoredWorkflow({
  id: "linkedin-search-people",
  name: "LinkedIn — search people",
  targetDomain: PLATFORM_DOMAIN,
  additionalDomains: ["www.linkedin.com"],
  intentDescription:
    "searches LinkedIn People for a name or keyword and returns the first result",
  variables: [
    {
      name: "searchQuery",
      type: "text",
      description: "Name or keyword to search People for",
      required: true,
    },
  ],
  inputSchema,
  intentMatcher: ({ intentSentence }) => {
    const s = intentSentence.toLowerCase();
    if (!s.includes("linkedin")) {
      return false;
    }
    return (
      /\b(search|find|look\s*up|lookup)\b/u.test(s) &&
      /\bpeople|person|profile|name\b/u.test(s)
    );
  },

  async run({ page, vars, creds, ctx }) {
    await ctx.step({ id: "open", title: "Open LinkedIn" }, async () => {
      await page.goto("https://www.linkedin.com/feed/", {
        waitUntil: "domcontentloaded",
      });
    });

    const currentUrl = page.url();
    if (LOGIN_URL_RE.test(currentUrl)) {
      await ctx.step({ id: "login", title: "Log in" }, async () => {
        await creds.fillUsername({
          selector: "input#username",
          fallbacks: [
            "input[name='session_key']",
            "input[autocomplete='username']",
          ],
          platform: PLATFORM_DOMAIN,
          page,
        });
        await creds.fillPassword({
          selector: "input#password",
          fallbacks: [
            "input[name='session_password']",
            "input[autocomplete='current-password']",
          ],
          platform: PLATFORM_DOMAIN,
          page,
        });
        await page.click(
          "button[type='submit'][aria-label*='Sign in' i], button[type='submit']"
        );
        await page.waitForURL(FEED_URL_RE, { timeout: 30_000 });
      });
    }

    const profile = await ctx.step(
      { id: "search", title: `Search People: ${vars.searchQuery}` },
      async () => {
        const url = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(vars.searchQuery)}`;
        await page.goto(url, { waitUntil: "domcontentloaded" });

        const firstResult = page
          .locator(
            "ul.reusable-search__entity-result-list li.reusable-search__result-container, div.search-results-container li[data-chameleon-result-urn]"
          )
          .first();

        await firstResult.waitFor({ state: "attached", timeout: 30_000 });

        const link = firstResult.locator("a[href*='/in/']").first();
        const profileUrl = await link.getAttribute("href");
        const nameNode = firstResult
          .locator("span[aria-hidden='true']")
          .first();
        const name = (await nameNode.textContent())?.trim() ?? null;

        if (!profileUrl) {
          throw new Error(
            "Could not extract a profile URL from the first result."
          );
        }

        return {
          name,
          profileUrl: profileUrl.startsWith("http")
            ? profileUrl
            : `https://www.linkedin.com${profileUrl}`,
        };
      }
    );

    return {
      summary: profile.name
        ? `Top match: ${profile.name} — ${profile.profileUrl}`
        : `Top match: ${profile.profileUrl}`,
      data: profile,
    };
  },
});
