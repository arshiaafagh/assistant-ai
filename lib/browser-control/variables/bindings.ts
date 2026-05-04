/**
 * Runtime binding system — step output → next step's input.
 *
 * Each workflow run starts with empty bindings. Extract and tool_call
 * steps write to bindings; subsequent steps read from them via {{name}}.
 * Bindings take priority over resolved variables when both have the same key.
 */

export type Bindings = Record<string, unknown>;
export type ResolvedVariables = Record<string, unknown>;

/**
 * Interpolate a single template string using resolved variables and bindings.
 * Throws if a referenced variable is not present in either map.
 * Credentials are never interpolated here — they go through the credential injector.
 */
export function interpolate(
  template: string,
  resolved: ResolvedVariables,
  bindings: Bindings
): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => {
    if (key in bindings) {
      return String(bindings[key]);
    }
    if (key in resolved) {
      return String(resolved[key]);
    }
    throw new Error(`Unresolved variable: ${key}`);
  });
}

/**
 * Recursively interpolate all string values in a plain object.
 */
export function interpolateRecord(
  obj: Record<string, unknown>,
  resolved: ResolvedVariables,
  bindings: Bindings
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") {
      out[k] = interpolate(v, resolved, bindings);
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        typeof item === "string" ? interpolate(item, resolved, bindings) : item
      );
    } else if (typeof v === "object" && v !== null) {
      out[k] = interpolateRecord(
        v as Record<string, unknown>,
        resolved,
        bindings
      );
    } else {
      out[k] = v;
    }
  }
  return out;
}
