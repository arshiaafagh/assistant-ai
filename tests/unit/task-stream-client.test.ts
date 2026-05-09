import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type EventSourceLike,
  TaskStreamClient,
} from "@/lib/streaming/task-stream-client";

type Listener = (e: unknown) => void;

class FakeEventSource implements EventSourceLike {
  url: string;
  // Production code now registers listeners for both "message" AND every
  // named SSE event kind (task-plan, task-status, ...). Use a Map so unknown
  // event types don't crash the fake by indexing into undefined fields.
  listeners: Map<string, Listener[]> = new Map();
  closed = false;

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: Listener): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(listener);
    this.listeners.set(type, arr);
  }

  close(): void {
    this.closed = true;
  }

  emitOpen(): void {
    for (const l of this.listeners.get("open") ?? []) l({});
  }

  emitMessage(payload: { lastEventId: string; data: string }): void {
    for (const l of this.listeners.get("message") ?? []) l(payload);
  }

  emitNamed(
    kind: string,
    payload: { lastEventId: string; data: string }
  ): void {
    for (const l of this.listeners.get(kind) ?? []) l(payload);
  }

  emitError(): void {
    for (const l of this.listeners.get("error") ?? []) l({});
  }
}

describe("TaskStreamClient", () => {
  let created: FakeEventSource[];
  let timers: Array<{ cb: () => void; ms: number }>;
  let now = 0;

  function factory(url: string): EventSourceLike {
    const es = new FakeEventSource(url);
    created.push(es);
    return es;
  }

  function makeClient(opts?: {
    initialSeq?: number;
    maxAttempts?: number;
    onEvent?: (evt: { id: number; kind: string; data: unknown }) => void;
    onState?: (s: {
      isConnected: boolean;
      lastError: string | null;
      attempts: number;
    }) => void;
  }) {
    return new TaskStreamClient({
      taskId: "abc",
      factory,
      initialSeq: opts?.initialSeq ?? 0,
      maxAttempts: opts?.maxAttempts ?? 5,
      backoffBaseMs: 100,
      backoffCapMs: 800,
      onEvent: opts?.onEvent ?? vi.fn(),
      onState: opts?.onState ?? vi.fn(),
      now: () => now,
      setTimeoutFn: ((cb: () => void, ms: number) => {
        const handle = { cb, ms };
        timers.push(handle);
        return handle;
      }) as unknown as typeof setTimeout,
      clearTimeoutFn: ((h: unknown) => {
        const idx = timers.indexOf(h as { cb: () => void; ms: number });
        if (idx >= 0) timers.splice(idx, 1);
      }) as unknown as typeof clearTimeout,
    });
  }

  function fireTimers() {
    const pending = timers.splice(0, timers.length);
    for (const t of pending) t.cb();
  }

  beforeEach(() => {
    created = [];
    timers = [];
    now = 0;
  });

  it("opens an EventSource on start and reports connected on open", () => {
    const onState = vi.fn();
    const client = makeClient({ onState });
    client.start();
    expect(created).toHaveLength(1);
    expect(created[0].url).toContain("/api/tasks/abc/stream");
    created[0].emitOpen();
    const lastCall = onState.mock.calls.at(-1)?.[0];
    expect(lastCall?.isConnected).toBe(true);
  });

  it("delivers parsed messages via onEvent and tracks lastSeq", () => {
    const onEvent = vi.fn();
    const client = makeClient({ onEvent });
    client.start();
    created[0].emitOpen();
    created[0].emitMessage({
      lastEventId: "3",
      data: '{"status":"running"}',
    });
    expect(onEvent).toHaveBeenCalledWith({
      id: 3,
      kind: "message",
      data: { status: "running" },
    });
    expect(client.lastSeq).toBe(3);
  });

  it("reconnects on error after backoff with sinceSeq in the URL", () => {
    const onState = vi.fn();
    const client = makeClient({ onState });
    client.start();
    created[0].emitOpen();
    created[0].emitMessage({
      lastEventId: "5",
      data: '{"status":"running"}',
    });
    created[0].emitError();
    // Backoff scheduled, no new EventSource yet.
    expect(created).toHaveLength(1);
    fireTimers();
    expect(created).toHaveLength(2);
    expect(created[1].url).toContain("sinceSeq=5");
  });

  it("stops retrying after maxAttempts and reports lastError", () => {
    const onState = vi.fn();
    const client = makeClient({ maxAttempts: 2, onState });
    client.start();
    created[0].emitError();
    fireTimers(); // attempt 2
    created[1].emitError();
    fireTimers(); // would be attempt 3 → should not start
    // No new ES created after attempts cap.
    expect(created).toHaveLength(2);
    const lastState = onState.mock.calls.at(-1)?.[0];
    expect(lastState?.lastError).toBe("disconnected");
  });

  it("retry() resets attempts and reconnects immediately", () => {
    const client = makeClient({ maxAttempts: 1 });
    client.start();
    created[0].emitError();
    fireTimers(); // exhausted
    expect(created).toHaveLength(1);
    client.retry();
    expect(created).toHaveLength(2);
  });

  it("stop() closes the current EventSource and stops scheduling", () => {
    const client = makeClient();
    client.start();
    client.stop();
    expect(created[0].closed).toBe(true);
    created[0].emitError();
    expect(timers).toHaveLength(0);
  });

  it("uses initialSeq on first connect URL", () => {
    const client = makeClient({ initialSeq: 12 });
    client.start();
    expect(created[0].url).toContain("sinceSeq=12");
  });
});
