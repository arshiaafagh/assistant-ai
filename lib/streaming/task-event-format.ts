/**
 * SSE wire format helpers for the task event stream.
 *
 * Wire shape:
 *   id: <seq>\n
 *   event: <kind>\n
 *   data: <json>\n
 *   \n
 *
 * EventSource clients use the `id:` line as `Last-Event-ID` on reconnect,
 * which the stream route honors to replay missed events from `task_event`.
 */

export interface FormatSSEArgs {
  id: number;
  event: string;
  data: unknown;
  /**
   * When true, treat `data` as a pre-formatted string and split it across
   * `data:` lines per SSE rules (one line per `\n`). Default false: the
   * value is JSON-stringified.
   */
  raw?: boolean;
}

export function formatSSE({ id, event, data, raw = false }: FormatSSEArgs): string {
  const serialized =
    raw && typeof data === "string" ? data : JSON.stringify(data);
  const dataLines = serialized
    .split("\n")
    .map((line) => `data: ${line}`)
    .join("\n");
  return `id: ${id}\nevent: ${event}\n${dataLines}\n\n`;
}

/**
 * SSE comment frame used as a keepalive. Browsers do not deliver this to
 * EventSource consumers but it keeps the underlying TCP connection from
 * being collected by intermediate proxies.
 */
export function formatHeartbeat(): string {
  return ": keepalive\n\n";
}

/**
 * Parse an SSE event's `data` payload (raw JSON string) into a typed value.
 * Throws on invalid JSON.
 */
export function parseSSEData<T = unknown>(rawData: string): T {
  return JSON.parse(rawData) as T;
}
