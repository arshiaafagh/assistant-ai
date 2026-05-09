import { describe, expect, it } from "vitest";
import {
  formatHeartbeat,
  formatSSE,
  parseSSEData,
} from "@/lib/streaming/task-event-format";

describe("formatSSE", () => {
  it("emits id, event, and JSON data lines terminated by a blank line", () => {
    const out = formatSSE({
      id: 7,
      event: "task-status",
      data: { status: "running" },
    });
    expect(out).toBe(
      'id: 7\nevent: task-status\ndata: {"status":"running"}\n\n'
    );
  });

  it("escapes embedded newlines by emitting one data: line per JSON line", () => {
    // We always JSON.stringify the payload, which produces no raw newlines.
    // Defensive: if an upstream caller passes a pre-stringified blob with
    // newlines, formatSSE must split it across multiple data: lines so the
    // SSE wire stays valid.
    const out = formatSSE({
      id: 1,
      event: "task-step-completed",
      data: "line1\nline2\nline3",
    });
    expect(out).toBe(
      'id: 1\nevent: task-step-completed\ndata: "line1\\nline2\\nline3"\n\n'
    );
  });

  it("handles complex object payloads", () => {
    const out = formatSSE({
      id: 42,
      event: "task-step-started",
      data: { nodeId: "n1", kind: "tool", title: "Search arXiv" },
    });
    expect(out).toBe(
      'id: 42\nevent: task-step-started\ndata: {"nodeId":"n1","kind":"tool","title":"Search arXiv"}\n\n'
    );
  });

  it("accepts pre-serialized data via the data field as a string when raw is true", () => {
    // When raw=true, treat data as a pre-formatted string and split across
    // data: lines per SSE rules. This is the path that handles literal
    // newlines if they ever appear.
    const out = formatSSE({
      id: 3,
      event: "log",
      data: "first\nsecond",
      raw: true,
    });
    expect(out).toBe("id: 3\nevent: log\ndata: first\ndata: second\n\n");
  });
});

describe("formatHeartbeat", () => {
  it("returns an SSE comment frame", () => {
    expect(formatHeartbeat()).toBe(": keepalive\n\n");
  });
});

describe("parseSSEData", () => {
  it("parses a JSON string back to a typed value", () => {
    const parsed = parseSSEData<{ status: string }>('{"status":"running"}');
    expect(parsed).toEqual({ status: "running" });
  });

  it("throws on invalid JSON", () => {
    expect(() => parseSSEData("not-json")).toThrow();
  });
});
