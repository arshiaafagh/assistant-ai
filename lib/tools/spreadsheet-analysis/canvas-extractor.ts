import "server-only";

import {
  type CanvasSpec,
  canvasSpecSchema,
} from "@/lib/tools/inline-canvas/spec";

const BEGIN_MARKER = "CANVAS_SPEC_BEGIN";
const END_MARKER = "CANVAS_SPEC_END";

export type CanvasExtractionResult = {
  spec: CanvasSpec;
  // stdout with the canvas block stripped — what we surface as the model-facing summary.
  cleanedStdout: string;
};

export function extractCanvasSpecFromStdout(
  stdout: string
): CanvasExtractionResult {
  const begin = stdout.indexOf(BEGIN_MARKER);
  const end = stdout.indexOf(END_MARKER, begin + BEGIN_MARKER.length);
  if (begin === -1 || end === -1) {
    throw new Error(
      "Spreadsheet analysis ran in canvas mode but did not emit CANVAS_SPEC_BEGIN/END markers in stdout."
    );
  }

  const rawJson = stdout.slice(begin + BEGIN_MARKER.length, end).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    throw new Error(
      `Spreadsheet analysis emitted invalid JSON between canvas markers: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  const validated = canvasSpecSchema.safeParse(parsed);
  if (!validated.success) {
    const issue = validated.error.issues[0];
    const path = issue?.path.join(".") || "(root)";
    throw new Error(
      `Spreadsheet analysis emitted a canvas spec that failed schema validation at ${path}: ${
        issue?.message ?? "unknown"
      }`
    );
  }

  const before = stdout.slice(0, begin).trimEnd();
  const after = stdout.slice(end + END_MARKER.length).trimStart();
  const cleanedStdout = [before, after].filter(Boolean).join("\n").trim();

  return { spec: validated.data, cleanedStdout };
}
