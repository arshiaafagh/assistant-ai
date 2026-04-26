import { AsyncLocalStorage } from "node:async_hooks";
import type { SkillProgressEvent } from "./types";

// AsyncLocalStorage lets any code deep inside a skill's execution tree
// (Mastra steps, helper utilities, etc.) emit progress events without
// having to thread an `emit` function through every call site.

type Emitter = (event: SkillProgressEvent) => void;

const emitterStorage = new AsyncLocalStorage<Emitter>();

// Run `fn` with `emit` available to anything called inside it.
export function withEmitter<T>(
  emit: Emitter,
  fn: () => Promise<T>
): Promise<T> {
  return emitterStorage.run(emit, fn);
}

// Get the active emitter, if any. Used by helpers like `emitProgress`
// and `step` so skill code can emit without the context object in hand.
export function getEmitter(): Emitter | undefined {
  return emitterStorage.getStore();
}

// Emit a single progress event from anywhere within an active skill run.
// Silently no-ops if called outside a skill context.
export function emitProgress(event: SkillProgressEvent): void {
  const emit = getEmitter();
  emit?.(event);
}

// Wrap an async function with running/done/failed step events. Use this
// for any meaningful unit of work in a skill so the user sees progress.
export async function step<T>(
  meta: { id: string; title: string; detail?: string },
  fn: () => Promise<T>
): Promise<T> {
  emitProgress({
    kind: "step",
    id: meta.id,
    title: meta.title,
    status: "running",
    detail: meta.detail,
  });
  try {
    const result = await fn();
    emitProgress({
      kind: "step",
      id: meta.id,
      title: meta.title,
      status: "done",
    });
    return result;
  } catch (error) {
    emitProgress({
      kind: "step",
      id: meta.id,
      title: meta.title,
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
