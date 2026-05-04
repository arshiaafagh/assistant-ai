/**
 * Variable interpolation for the replay engine.
 *
 * Resolves {{variableName}} placeholders in step fields using resolved variables
 * (from the variable resolver) and runtime bindings (from earlier step outputs).
 * Bindings take priority over resolved variables.
 *
 * Credential-typed variables are NEVER interpolated here — they go through the
 * credential injector's raw Playwright fill path.
 */

import type {
  Bindings,
  ResolvedVariables,
} from "@/lib/browser-control/variables/bindings";

/**
 * Interpolate a single template string.
 * Throws if a referenced key is absent from both maps.
 */
export function interpolateString(
  template: string,
  vars: ResolvedVariables,
  bindings: Bindings
): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => {
    if (key in bindings) {
      return String(bindings[key]);
    }
    if (key in vars) {
      return String(vars[key]);
    }
    throw new Error(`Unresolved variable: ${key}`);
  });
}

/**
 * Recursively interpolate all string values in a plain object.
 */
export function interpolateRecord(
  obj: Record<string, unknown>,
  vars: ResolvedVariables,
  bindings: Bindings
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") {
      out[k] = interpolateString(v, vars, bindings);
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        typeof item === "string"
          ? interpolateString(item, vars, bindings)
          : item
      );
    } else if (typeof v === "object" && v !== null) {
      out[k] = interpolateRecord(v as Record<string, unknown>, vars, bindings);
    } else {
      out[k] = v;
    }
  }
  return out;
}
