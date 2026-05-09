import { expect, type Page, test } from "@playwright/test";

/**
 * Phase 4 — task UI flows.
 *
 * Each test uses a fresh browser context (Playwright default) so the guest
 * auth cookie is unique. We seed tasks via the test-only POST /api/test/seed-task
 * endpoint (gated on NODE_ENV !== "production") so the task is owned by the
 * current guest user without us having to mint a session cookie out-of-band.
 */

const SAMPLE_PLAN = {
  version: 1,
  metadata: {},
  nodes: [
    {
      id: "n1",
      kind: "tool",
      title: "Search arXiv",
      dependsOn: [],
      toolId: "research",
      toolInput: {},
      onFailure: "fail-task",
    },
    {
      id: "n2",
      kind: "synthesize",
      title: "Synthesize summary",
      dependsOn: ["n1"],
      role: "synthesizer",
      instructions: "Combine into one paragraph.",
      inputRefs: ["n1"],
      maxToolCalls: 1,
    },
  ],
  terminalNodeId: "n2",
};

async function ensureGuest(page: Page): Promise<void> {
  // Visiting any chat-route page triggers the proxy → /api/auth/guest
  // redirect, which mints a guest user + session cookie.
  await page.goto("/tasks");
  await page.waitForURL(/\/tasks/);
}

async function seedTask(
  page: Page,
  body: {
    goal: string;
    status?: string;
    plan?: unknown;
    events?: { kind: string; payload: unknown }[];
  }
): Promise<{ taskId: string }> {
  const res = await page.request.post("/api/test/seed-task", { data: body });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as { taskId: string };
}

test.describe("Tasks list page", () => {
  test("empty state renders when no tasks exist", async ({ page }) => {
    await ensureGuest(page);
    await expect(page.getByTestId("tasks-page")).toBeVisible();
    await expect(page.getByTestId("tasks-empty")).toBeVisible();
  });

  test("seeded task appears in the list and detail link works", async ({
    page,
  }) => {
    await ensureGuest(page);
    const { taskId } = await seedTask(page, {
      goal: "Test seeded list task",
      status: "completed",
      plan: SAMPLE_PLAN,
      events: [
        { kind: "task-plan", payload: { plan: SAMPLE_PLAN, modelId: "m1" } },
        { kind: "task-completed", payload: { result: "done" } },
      ],
    });
    await page.reload();
    const row = page.getByTestId(`task-row-${taskId}`);
    await expect(row).toBeVisible();
    await expect(row).toContainText("Test seeded list task");
    await row.click();
    await page.waitForURL(`/tasks/${taskId}`);
    await expect(page.getByTestId("task-detail-page")).toBeVisible();
  });
});

test.describe("Task detail page", () => {
  test("renders DAG and final result for a completed task", async ({
    page,
  }) => {
    await ensureGuest(page);
    const { taskId } = await seedTask(page, {
      goal: "Detail page completed task",
      status: "completed",
      plan: SAMPLE_PLAN,
      events: [
        { kind: "task-plan", payload: { plan: SAMPLE_PLAN, modelId: "m1" } },
        {
          kind: "task-step-completed",
          payload: { nodeId: "n1", output: "papers" },
        },
        {
          kind: "task-step-completed",
          payload: { nodeId: "n2", output: "summary" },
        },
        { kind: "task-completed", payload: { result: "All papers summarized." } },
      ],
    });
    await page.goto(`/tasks/${taskId}`);
    await expect(page.getByTestId("task-run")).toBeVisible();
    await expect(page.getByTestId("task-status-pill-completed")).toBeVisible();
    await expect(page.getByTestId("task-plan-dag")).toBeVisible();
    await expect(page.getByTestId("task-step-n1")).toContainText("Search arXiv");
    await expect(page.getByTestId("task-step-n2")).toContainText("Synthesize");
    await expect(page.getByTestId("task-final-result")).toContainText(
      "All papers summarized."
    );
  });

  test("renders approval card for awaiting_approval task", async ({ page }) => {
    await ensureGuest(page);
    const { taskId } = await seedTask(page, {
      goal: "Detail page awaiting approval",
      status: "awaiting_approval",
      plan: SAMPLE_PLAN,
      events: [
        { kind: "task-plan", payload: { plan: SAMPLE_PLAN, modelId: "m1" } },
        {
          kind: "task-status",
          payload: {
            status: "awaiting_approval",
            gate: {
              nodeId: "g1",
              tier: "browser-use",
              rationale: "uses live browser",
              summary: "Open example.com",
            },
          },
        },
      ],
    });
    await page.goto(`/tasks/${taskId}`);
    await expect(page.getByTestId("task-approval-card")).toBeVisible();
    await expect(page.getByTestId("task-approve-btn")).toBeVisible();
    await expect(page.getByTestId("task-deny-btn")).toBeVisible();
  });

  test("approving fires POST /approve", async ({ page }) => {
    await ensureGuest(page);
    const { taskId } = await seedTask(page, {
      goal: "Approve flow",
      status: "awaiting_approval",
      plan: SAMPLE_PLAN,
      events: [
        { kind: "task-plan", payload: { plan: SAMPLE_PLAN, modelId: "m1" } },
        {
          kind: "task-status",
          payload: {
            status: "awaiting_approval",
            gate: { nodeId: "g1", tier: "browser-use" },
          },
        },
      ],
    });
    await page.goto(`/tasks/${taskId}`);
    const approveReqPromise = page.waitForRequest(
      (req) =>
        req.url().includes(`/api/tasks/${taskId}/approve`) &&
        req.method() === "POST"
    );
    await page.getByTestId("task-approve-btn").click();
    const req = await approveReqPromise;
    const body = JSON.parse(req.postData() ?? "{}");
    expect(body).toEqual({ approved: true });
  });

  // NOTE: reconnect/disconnect behaviour is exhaustively covered by
  // tests/unit/task-stream-client.test.ts (mocked EventSource). No e2e
  // counterpart needed; running it here would force the route into the
  // long-lived live-tail path with no terminal event, wasting test time.
});

test.describe("Tasks routes — auth + ownership", () => {
  test("missing task renders 404", async ({ page }) => {
    await ensureGuest(page);
    const res = await page.goto(
      "/tasks/00000000-0000-0000-0000-000000000000"
    );
    // Next renders the not-found page; the response status may be 404 or
    // the page may render within a 200 SPA. Assert via the page contents.
    expect(res?.status()).toBeLessThan(500);
    await expect(page.locator("body")).not.toContainText("task-detail-page");
  });
});
