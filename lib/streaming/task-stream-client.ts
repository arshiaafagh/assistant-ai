/**
 * Framework-agnostic EventSource state machine for the task stream.
 *
 * Lives outside of React so it can be exhaustively unit-tested in vitest's
 * node environment. The React layer (`hooks/use-task-run.ts`) wraps it.
 *
 * Responsibilities:
 *  - Open an EventSource against `/api/tasks/<taskId>/stream`.
 *  - Parse incoming `MessageEvent` data and forward via `onEvent`.
 *  - Track `lastSeq` from `lastEventId`; reconnect with `?sinceSeq=N` so
 *    the server replays missed frames from the durable ledger.
 *  - Capped exponential backoff on errors; surface "disconnected" after
 *    `maxAttempts`.
 */

export interface StreamEvent {
  id: number;
  kind: string;
  data: unknown;
}

export interface StreamState {
  isConnected: boolean;
  lastError: string | null;
  attempts: number;
}

export interface EventSourceLike {
  addEventListener(type: string, listener: (e: unknown) => void): void;
  close(): void;
}

// All known event kinds the server emits via SSE `event:` field. Browsers
// dispatch typed SSE frames to listeners registered with the matching name,
// NOT to the default "message" listener — so we must register each kind.
const TASK_EVENT_KINDS = [
  "task-plan",
  "task-status",
  "task-step-started",
  "task-step-completed",
  "task-completed",
  "task-failed",
] as const;

export type EventSourceFactory = (url: string) => EventSourceLike;

export interface TaskStreamClientOptions {
  taskId: string;
  initialSeq?: number;
  factory?: EventSourceFactory;
  onEvent: (evt: StreamEvent) => void;
  onState: (state: StreamState) => void;
  basePath?: string; // override for tests; defaults to /api/tasks
  maxAttempts?: number;
  backoffBaseMs?: number;
  backoffCapMs?: number;
  now?: () => number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}

const DEFAULT_BASE_PATH = "/api/tasks";

function defaultFactory(url: string): EventSourceLike {
  // EventSource is part of the browser DOM lib. We treat the missing global
  // case as a programmer error so factory injection in tests is mandatory.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const Ctor = (globalThis as any).EventSource;
  if (!Ctor) {
    throw new Error(
      "EventSource not available; pass a factory in non-browser contexts."
    );
  }
  return new Ctor(url, { withCredentials: true }) as EventSourceLike;
}

export class TaskStreamClient {
  private readonly opts: Required<
    Pick<
      TaskStreamClientOptions,
      | "factory"
      | "basePath"
      | "maxAttempts"
      | "backoffBaseMs"
      | "backoffCapMs"
      | "now"
      | "setTimeoutFn"
      | "clearTimeoutFn"
    >
  > &
    TaskStreamClientOptions;

  private es: EventSourceLike | null = null;
  private retryHandle: unknown = null;
  private attempts = 0;
  private seq: number;
  private stopped = false;
  private isConnected = false;
  private lastError: string | null = null;

  constructor(opts: TaskStreamClientOptions) {
    this.opts = {
      ...opts,
      factory: opts.factory ?? defaultFactory,
      basePath: opts.basePath ?? DEFAULT_BASE_PATH,
      maxAttempts: opts.maxAttempts ?? 5,
      backoffBaseMs: opts.backoffBaseMs ?? 250,
      backoffCapMs: opts.backoffCapMs ?? 4000,
      now: opts.now ?? Date.now,
      setTimeoutFn: opts.setTimeoutFn ?? setTimeout,
      clearTimeoutFn: opts.clearTimeoutFn ?? clearTimeout,
    };
    this.seq = opts.initialSeq ?? 0;
  }

  get lastSeq(): number {
    return this.seq;
  }

  start(): void {
    this.stopped = false;
    this.attempts = 0;
    this.lastError = null;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.cancelRetry();
    if (this.es) {
      this.es.close();
      this.es = null;
    }
  }

  retry(): void {
    if (this.es) {
      this.es.close();
      this.es = null;
    }
    this.cancelRetry();
    this.attempts = 0;
    this.lastError = null;
    this.stopped = false;
    this.connect();
  }

  private connect(): void {
    if (this.stopped) return;
    const url = this.buildUrl();
    this.es = this.opts.factory(url);
    this.attempts++;
    this.es.addEventListener("open", () => this.handleOpen());
    this.es.addEventListener("message", (e) => this.handleMessage(e));
    // Server tags each frame with `event: <kind>`; browser EventSource
    // routes those to named-event listeners, bypassing "message".
    for (const kind of TASK_EVENT_KINDS) {
      this.es.addEventListener(kind, (e) => this.handleMessage(e));
    }
    this.es.addEventListener("error", () => this.handleError());
  }

  private buildUrl(): string {
    const base = `${this.opts.basePath}/${encodeURIComponent(this.opts.taskId)}/stream`;
    return this.seq > 0 ? `${base}?sinceSeq=${this.seq}` : base;
  }

  private handleOpen(): void {
    this.isConnected = true;
    this.attempts = 0;
    this.lastError = null;
    this.publishState();
  }

  private handleMessage(e: unknown): void {
    const me = e as { lastEventId?: string; data?: string };
    if (!me?.data) return;
    let data: unknown;
    try {
      data = JSON.parse(me.data);
    } catch {
      return;
    }
    const id = Number(me.lastEventId ?? "0");
    if (Number.isFinite(id) && id > this.seq) this.seq = id;
    this.opts.onEvent({ id, kind: "message", data });
  }

  private handleError(): void {
    this.isConnected = false;
    if (this.es) {
      this.es.close();
      this.es = null;
    }
    if (this.stopped) return;
    if (this.attempts >= this.opts.maxAttempts) {
      this.lastError = "disconnected";
      this.publishState();
      return;
    }
    const delay = Math.min(
      this.opts.backoffCapMs,
      this.opts.backoffBaseMs * 2 ** Math.max(0, this.attempts - 1)
    );
    this.publishState();
    this.retryHandle = this.opts.setTimeoutFn(() => {
      this.retryHandle = null;
      this.connect();
    }, delay);
  }

  private cancelRetry(): void {
    if (this.retryHandle != null) {
      this.opts.clearTimeoutFn(this.retryHandle as ReturnType<typeof setTimeout>);
      this.retryHandle = null;
    }
  }

  private publishState(): void {
    this.opts.onState({
      isConnected: this.isConnected,
      lastError: this.lastError,
      attempts: this.attempts,
    });
  }
}
