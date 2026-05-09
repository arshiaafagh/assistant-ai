import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.fn();
const getTaskByIdMock = vi.fn();
const getTaskEventsSinceMock = vi.fn();
const subscribeRedisTaskStreamMock = vi.fn();
const tasksEnabledMock = { value: true };

vi.mock("@/app/(auth)/auth", () => ({ auth: () => authMock() }));
vi.mock("@/lib/db/queries", () => ({
  getTaskById: (...args: unknown[]) => getTaskByIdMock(...args),
  getTaskEventsSince: (...args: unknown[]) => getTaskEventsSinceMock(...args),
}));
vi.mock("@/lib/streaming/channels", () => ({
  subscribeRedisTaskStream: (...args: unknown[]) =>
    subscribeRedisTaskStreamMock(...args),
}));
vi.mock("@/lib/feature-flags", () => ({
  get TASKS_ENABLED() {
    return tasksEnabledMock.value;
  },
}));

function makeRequest(opts?: {
  url?: string;
  headers?: Record<string, string>;
}): Request {
  return new Request(opts?.url ?? "http://localhost/api/tasks/abc/stream", {
    method: "GET",
    headers: opts?.headers,
  });
}

async function readStream(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let out = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value);
  }
  return out;
}

async function* emptyAsyncIter() {
  // yield nothing, return immediately so the stream closes
  return;
}

describe("GET /api/tasks/[id]/stream", () => {
  beforeEach(() => {
    authMock.mockReset();
    getTaskByIdMock.mockReset();
    getTaskEventsSinceMock.mockReset().mockResolvedValue([]);
    subscribeRedisTaskStreamMock.mockReset().mockReturnValue(emptyAsyncIter());
    tasksEnabledMock.value = true;
    vi.resetModules();
  });

  it("returns 503 when TASKS_ENABLED is false", async () => {
    tasksEnabledMock.value = false;
    const { GET } = await import("@/app/api/tasks/[id]/stream/route");
    const res = await GET(makeRequest() as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(503);
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const { GET } = await import("@/app/api/tasks/[id]/stream/route");
    const res = await GET(makeRequest() as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 404 when task not found", async () => {
    authMock.mockResolvedValue({ user: { id: "u1" } });
    getTaskByIdMock.mockResolvedValue(null);
    const { GET } = await import("@/app/api/tasks/[id]/stream/route");
    const res = await GET(makeRequest() as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(404);
  });

  it("returns 403 when task belongs to a different user", async () => {
    authMock.mockResolvedValue({ user: { id: "u1" } });
    getTaskByIdMock.mockResolvedValue({ id: "abc", userId: "u2" });
    const { GET } = await import("@/app/api/tasks/[id]/stream/route");
    const res = await GET(makeRequest() as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(403);
  });

  it("streams backlog SSE frames in seq order", async () => {
    authMock.mockResolvedValue({ user: { id: "u1" } });
    getTaskByIdMock.mockResolvedValue({ id: "abc", userId: "u1" });
    getTaskEventsSinceMock.mockResolvedValue([
      {
        id: "e1",
        taskId: "abc",
        seq: 1,
        kind: "task-status",
        payload: { status: "running" },
        createdAt: new Date(),
      },
      {
        id: "e2",
        taskId: "abc",
        seq: 2,
        kind: "task-completed",
        payload: { result: "done" },
        createdAt: new Date(),
      },
    ]);
    const { GET } = await import("@/app/api/tasks/[id]/stream/route");
    const res = await GET(makeRequest() as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await readStream(res);
    const idx1 = body.indexOf("id: 1");
    const idx2 = body.indexOf("id: 2");
    expect(idx1).toBeGreaterThanOrEqual(0);
    expect(idx2).toBeGreaterThan(idx1);
    // Wire format: data is `{kind, payload}` so the client knows the event
    // kind without parsing the SSE event-line in the generic listener.
    expect(body).toContain('"kind":"task-status"');
    expect(body).toContain('"payload":{"status":"running"}');
    expect(body).toContain('"kind":"task-completed"');
    expect(body).toContain('"payload":{"result":"done"}');
  });

  it("forwards ?sinceSeq=N to getTaskEventsSince", async () => {
    authMock.mockResolvedValue({ user: { id: "u1" } });
    getTaskByIdMock.mockResolvedValue({ id: "abc", userId: "u1" });
    const { GET } = await import("@/app/api/tasks/[id]/stream/route");
    await GET(
      makeRequest({
        url: "http://localhost/api/tasks/abc/stream?sinceSeq=5",
      }) as never,
      { params: Promise.resolve({ id: "abc" }) }
    );
    expect(getTaskEventsSinceMock).toHaveBeenCalledWith("abc", 5);
  });

  it("Last-Event-ID header beats ?sinceSeq query param", async () => {
    authMock.mockResolvedValue({ user: { id: "u1" } });
    getTaskByIdMock.mockResolvedValue({ id: "abc", userId: "u1" });
    const { GET } = await import("@/app/api/tasks/[id]/stream/route");
    await GET(
      makeRequest({
        url: "http://localhost/api/tasks/abc/stream?sinceSeq=5",
        headers: { "last-event-id": "7" },
      }) as never,
      { params: Promise.resolve({ id: "abc" }) }
    );
    expect(getTaskEventsSinceMock).toHaveBeenCalledWith("abc", 7);
  });

  it("invokes subscribeRedisTaskStream with the latest seq after backlog", async () => {
    authMock.mockResolvedValue({ user: { id: "u1" } });
    getTaskByIdMock.mockResolvedValue({ id: "abc", userId: "u1" });
    getTaskEventsSinceMock.mockResolvedValue([
      {
        id: "e1",
        taskId: "abc",
        seq: 9,
        kind: "task-status",
        payload: { status: "running" },
        createdAt: new Date(),
      },
    ]);
    const { GET } = await import("@/app/api/tasks/[id]/stream/route");
    const res = await GET(makeRequest() as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    await readStream(res);
    expect(subscribeRedisTaskStreamMock).toHaveBeenCalledWith("abc", 9);
  });
});
