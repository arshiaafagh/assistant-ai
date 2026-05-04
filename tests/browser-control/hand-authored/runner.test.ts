/**
 * Tier 1 hand-authored runner — fixture-page unit test.
 *
 * Exercises lib/browser-control/hand-authored/runner.ts against a self-contained
 * inline HandAuthoredWorkflow + a fixture HTML page rendered via page.setContent.
 * No Browserbase, no DB, no real LLM — validates the runner contract only.
 *
 * The dev webServer in playwright.config.ts will be started (or reused if
 * already running) before this test executes — the runtime itself does not
 * touch the server. Set BROWSER_CONTROL_SKIP_WEBSERVER=1 to skip.
 */

import { expect, test } from "@playwright/test";
import { z } from "zod";
import type { CredentialInjector } from "@/lib/browser-control/credentials/inject";
import { runHandAuthored } from "@/lib/browser-control/hand-authored/runner";
import {
  defineHandAuthoredWorkflow,
  type HandAuthoredWorkflow,
} from "@/lib/browser-control/hand-authored/types";
import type { ToolContext, ToolProgressEvent } from "@/lib/tools/types";

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Fixture</title></head>
<body>
  <form id="search">
    <input name="q" />
    <input name="notes" />
    <button type="submit">Go</button>
  </form>
  <div id="result"></div>
  <script>
    document.getElementById('search').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = document.querySelector("[name='q']").value;
      const notes = document.querySelector("[name='notes']").value;
      document.getElementById('result').textContent = 'Searched: ' + q + ' | Notes: ' + notes;
    });
  </script>
</body>
</html>`;

type RecordedEvent = ToolProgressEvent;

const buildStubContext = (): {
  ctx: ToolContext;
  events: RecordedEvent[];
} => {
  const events: RecordedEvent[] = [];

  const ctx = {
    emit: (event: ToolProgressEvent) => {
      events.push(event);
    },
    step: <T>(
      _meta: { id: string; title: string; detail?: string },
      fn: () => Promise<T>
    ) => fn(),
    session: {
      user: { id: "test-user", email: "test@example.com" },
      expires: new Date(Date.now() + 60_000).toISOString(),
    } as unknown as ToolContext["session"],
    modelId: "test-model",
    selectModelForTask: () =>
      Promise.reject(new Error("selectModelForTask not used in this test")),
    generateTextWithModelRouter: () =>
      Promise.reject(
        new Error("generateTextWithModelRouter not used in this test")
      ),
    recentFiles: [],
    runId: "test-run-id",
    dataStream: {
      write: () => {
        /* noop */
      },
    } as unknown as ToolContext["dataStream"],
  } as unknown as ToolContext;

  return { ctx, events };
};

const buildStubInjector = (
  fillCalls: Array<{ field: string; selector: string }>
): CredentialInjector => ({
  fillUsername: ({ selector, page }) => {
    fillCalls.push({ field: "username", selector });
    return page.locator(selector).fill("stub-user");
  },
  fillPassword: ({ selector, page }) => {
    fillCalls.push({ field: "password", selector });
    return page.locator(selector).fill("stub-pass");
  },
  fillTotp: ({ selector, page }) => {
    fillCalls.push({ field: "totp", selector });
    return page.locator(selector).fill("000000");
  },
  fillCustom: ({ selector, page }) => {
    fillCalls.push({ field: "custom", selector });
    return page.locator(selector).fill("stub-custom");
  },
  fillByField: () => Promise.reject(new Error("not used")),
  fillOneTimeCode: ({ code, selector, page }) =>
    page.locator(selector).fill(code),
  hasCredentialFor: () => Promise.resolve(true),
});

const inputSchema = z.object({
  query: z.string().min(1),
  notes: z.string().optional(),
});

const buildFixtureWorkflow = (): HandAuthoredWorkflow =>
  defineHandAuthoredWorkflow({
    id: "_fixture",
    name: "Fixture workflow",
    targetDomain: "fixture.test",
    intentDescription: "test fixture for the hand-authored runner",
    variables: [
      {
        name: "query",
        type: "text",
        description: "what to search for",
        required: true,
      },
      {
        name: "notes",
        type: "text",
        description: "optional notes",
        required: false,
      },
    ],
    inputSchema,
    intentMatcher: () => true,

    async run({ page, vars, ctx }) {
      await ctx.step({ id: "fill-query", title: "Fill query" }, async () => {
        await page.fill("[name='q']", vars.query);
      });

      if (vars.notes) {
        await ctx.step({ id: "fill-notes", title: "Fill notes" }, async () => {
          await page.fill("[name='notes']", vars.notes ?? "");
        });
      }

      await ctx.step({ id: "submit", title: "Submit" }, async () => {
        await page.click("button[type='submit']");
      });

      const text = await page.locator("#result").textContent();
      return {
        summary: `Result: ${text ?? ""}`,
        data: { resultText: text ?? "" },
      };
    },
  });

test.describe("hand-authored runner", () => {
  test("validates input via inputSchema (rejects missing required field)", async ({
    page,
  }) => {
    await page.setContent(FIXTURE_HTML, { waitUntil: "domcontentloaded" });

    const { ctx } = buildStubContext();
    const fillCalls: Array<{ field: string; selector: string }> = [];
    const creds = buildStubInjector(fillCalls);
    const workflow = buildFixtureWorkflow();

    await expect(
      runHandAuthored({
        workflow,
        rawInput: {},
        page,
        creds,
        ctx,
      })
    ).rejects.toThrow();
  });

  test("end-to-end: fills, submits, returns summary against fixture page", async ({
    page,
  }) => {
    await page.setContent(FIXTURE_HTML, { waitUntil: "domcontentloaded" });

    const { ctx, events } = buildStubContext();
    const fillCalls: Array<{ field: string; selector: string }> = [];
    const creds = buildStubInjector(fillCalls);
    const workflow = buildFixtureWorkflow();

    const result = await runHandAuthored({
      workflow,
      rawInput: { query: "openai", notes: "from-test" },
      page,
      creds,
      ctx,
    });

    expect(result.summary).toContain("openai");
    expect(result.summary).toContain("from-test");
    const data = result.data as { resultText: string };
    expect(data.resultText).toBe("Searched: openai | Notes: from-test");
    // Smoke check: the runner did not unexpectedly emit any failed/error events.
    const failed = events.find(
      (e) => e.kind === "failed" || (e.kind === "log" && e.level === "error")
    );
    expect(failed).toBeUndefined();
  });

  test("optional variable is honored when omitted", async ({ page }) => {
    await page.setContent(FIXTURE_HTML, { waitUntil: "domcontentloaded" });

    const { ctx } = buildStubContext();
    const fillCalls: Array<{ field: string; selector: string }> = [];
    const creds = buildStubInjector(fillCalls);
    const workflow = buildFixtureWorkflow();

    const result = await runHandAuthored({
      workflow,
      rawInput: { query: "vercel" },
      page,
      creds,
      ctx,
    });

    const data = result.data as { resultText: string };
    expect(data.resultText).toBe("Searched: vercel | Notes: ");
  });
});
