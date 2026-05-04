/**
 * Generic illustrative hand-authored workflow.
 *
 * This file exists as a copy-paste template for engineers writing new Tier 1
 * workflows. It is registered in the hand-authored registry but the matcher
 * is intentionally restrictive (regex on "search.*example") so it never
 * matches real user goals — pointing at example.com is itself a guard.
 *
 * To author a new workflow:
 *   1. Copy this file to workflows/<your-id>.ts
 *   2. Set id, name, targetDomain, intentMatcher, intentDescription
 *   3. Define the Zod inputSchema and matching variables manifest
 *   4. Implement run() using ctx.step for labelled progress and creds.* for
 *      every credential field (NEVER hardcode or template a credential value)
 *   5. Add the import + array entry in registry.ts
 *
 * See 04-tier-1-hand-authored.md for the full contract.
 */

import { z } from "zod";
import { defineHandAuthoredWorkflow } from "@/lib/browser-control/hand-authored/types";

const inputSchema = z.object({
  targetItem: z.string().min(1),
  notes: z.string().optional(),
});

export const exampleWorkflow = defineHandAuthoredWorkflow({
  id: "_example",
  name: "Example workflow",
  targetDomain: "example.com",
  intentDescription: "demonstrates the hand-authored workflow contract",
  variables: [
    {
      name: "targetItem",
      type: "text",
      description: "Item to search for",
      required: true,
    },
    {
      name: "notes",
      type: "text",
      description: "Optional notes to add",
      required: false,
    },
  ],
  inputSchema,
  intentMatcher: ({ intentSentence }) =>
    /search.*example/iu.test(intentSentence),

  async run({ page, vars, creds, ctx }) {
    await ctx.step({ id: "navigate", title: "Open example.com" }, async () => {
      await page.goto("https://example.com", {
        waitUntil: "domcontentloaded",
      });
    });

    await ctx.step({ id: "login", title: "Log in" }, async () => {
      // Credentials NEVER touch any AI surface. The injector fills directly
      // via raw page.fill() with the value from the encrypted vault.
      await creds.fillUsername({
        selector: "[name='username']",
        fallbacks: [],
        platform: "example.com",
        page,
      });
      await creds.fillPassword({
        selector: "[name='password']",
        fallbacks: [],
        platform: "example.com",
        page,
      });
      await page.click("[type='submit']");
      await page.waitForURL(/\/dashboard/u);
    });

    await ctx.step({ id: "search", title: "Search" }, async () => {
      await page.fill("[name='q']", vars.targetItem);
      await page.click("[type='submit']");
    });

    if (vars.notes) {
      await ctx.step({ id: "notes", title: "Add notes" }, async () => {
        await page.fill("[name='notes']", vars.notes ?? "");
        await page.click("button:has-text('Save')");
      });
    }

    return { summary: `Searched for "${vars.targetItem}"` };
  },
});
