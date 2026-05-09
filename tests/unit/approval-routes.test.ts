import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.fn();
const getTaskByIdMock = vi.fn();
const appendTaskAuditMock = vi.fn();
const inngestSendMock = vi.fn();

vi.mock("@/app/(auth)/auth", () => ({ auth: () => authMock() }));
vi.mock("@/lib/db/queries", () => ({
  getTaskById: (...args: unknown[]) => getTaskByIdMock(...args),
  appendTaskAudit: (...args: unknown[]) => appendTaskAuditMock(...args),
}));
vi.mock("@/lib/inngest/client", () => ({
  inngest: { send: (...args: unknown[]) => inngestSendMock(...args) },
}));
vi.mock("@/lib/feature-flags", () => ({ TASKS_ENABLED: true }));

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/tasks/abc/approve", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

describe("POST /api/tasks/[id]/approve", () => {
  beforeEach(() => {
    authMock.mockReset();
    getTaskByIdMock.mockReset();
    appendTaskAuditMock.mockReset().mockResolvedValue(undefined);
    inngestSendMock.mockReset().mockResolvedValue(undefined);
    vi.resetModules();
  });

  it("rejects unauthenticated callers (401)", async () => {
    authMock.mockResolvedValue(null);
    const { POST } = await import("@/app/api/tasks/[id]/approve/route");
    const res = await POST(makeRequest({ approved: true }) as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(401);
  });

  it("rejects tasks owned by another user (403)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-a" } });
    getTaskByIdMock.mockResolvedValue({ id: "abc", userId: "user-b" });
    const { POST } = await import("@/app/api/tasks/[id]/approve/route");
    const res = await POST(makeRequest({ approved: true }) as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(403);
  });

  it("returns 404 if task not found", async () => {
    authMock.mockResolvedValue({ user: { id: "user-a" } });
    getTaskByIdMock.mockResolvedValue(null);
    const { POST } = await import("@/app/api/tasks/[id]/approve/route");
    const res = await POST(makeRequest({ approved: true }) as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(404);
  });

  it("rejects malformed body (400)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-a" } });
    getTaskByIdMock.mockResolvedValue({ id: "abc", userId: "user-a" });
    const { POST } = await import("@/app/api/tasks/[id]/approve/route");
    const res = await POST(makeRequest({ wrong: true }) as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(400);
  });

  it("writes audit row and sends task.resume on approve", async () => {
    authMock.mockResolvedValue({ user: { id: "user-a" } });
    getTaskByIdMock.mockResolvedValue({ id: "abc", userId: "user-a" });
    const { POST } = await import("@/app/api/tasks/[id]/approve/route");
    const res = await POST(makeRequest({ approved: true }) as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(200);
    expect(appendTaskAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "abc", kind: "approve" })
    );
    expect(inngestSendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "task.resume",
        data: { taskId: "abc", approved: true },
      })
    );
  });

  it("writes deny audit row when approved=false", async () => {
    authMock.mockResolvedValue({ user: { id: "user-a" } });
    getTaskByIdMock.mockResolvedValue({ id: "abc", userId: "user-a" });
    const { POST } = await import("@/app/api/tasks/[id]/approve/route");
    const res = await POST(makeRequest({ approved: false }) as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(200);
    expect(appendTaskAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "deny" })
    );
  });
});

describe("POST /api/tasks/[id]/cancel", () => {
  beforeEach(() => {
    authMock.mockReset();
    getTaskByIdMock.mockReset();
    appendTaskAuditMock.mockReset().mockResolvedValue(undefined);
    inngestSendMock.mockReset().mockResolvedValue(undefined);
    vi.resetModules();
  });

  it("writes cancel audit and sends task.cancel", async () => {
    authMock.mockResolvedValue({ user: { id: "user-a" } });
    getTaskByIdMock.mockResolvedValue({ id: "abc", userId: "user-a" });
    const { POST } = await import("@/app/api/tasks/[id]/cancel/route");
    const req = new Request("http://localhost/api/tasks/abc/cancel", {
      method: "POST",
    });
    const res = await POST(req as never, {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(res.status).toBe(200);
    expect(appendTaskAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "abc", kind: "cancel" })
    );
    expect(inngestSendMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "task.cancel", data: { taskId: "abc" } })
    );
  });
});
