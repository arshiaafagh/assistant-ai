import type { TaskPlan } from "./plan-schema";

/**
 * Tools whose single-node plans are cheap enough and side-effect-free
 * enough to run inline within the chat HTTP turn. Anything outside this
 * set is queued through Inngest.
 */
export const INLINE_FAST_TOOLS: ReadonlySet<string> = new Set([
  "summarize",
  "research",
]);

export type ExecutionMode = "inline" | "queue";

export type ExecutionDecision = {
  mode: ExecutionMode;
  reason: string;
};

/**
 * Decide whether a plan should run inline (within the chat turn's
 * streamText) or be queued onto Inngest. The criteria are deliberately
 * narrow — anything ambiguous queues.
 *
 * INLINE iff ALL of:
 *   - exactly one non-terminal node, OR a single tool node that is also
 *     terminal (depth = 1).
 *   - that node is `kind: "tool"`.
 *   - `toolId` ∈ `INLINE_FAST_TOOLS`.
 *   - no approval gate anywhere.
 *   - no synthesize node depending on multiple inputs.
 */
export function decideExecutionMode(plan: TaskPlan): ExecutionDecision {
  if (plan.nodes.some((n) => n.kind === "approval-gate")) {
    return { mode: "queue", reason: "plan contains approval-gate" };
  }

  // Drop terminal-synthesize node (the chat turn can synthesize itself).
  const nonTerminal = plan.nodes.filter((n) => n.id !== plan.terminalNodeId);

  if (nonTerminal.length > 1) {
    return { mode: "queue", reason: "plan has more than one work node" };
  }

  // Case 1: zero work nodes — terminal-only plan. Defer to inline (chat
  // can answer directly), but only if terminal is a synthesize/tool that
  // has no upstream deps. Single-tool plan with terminal == that tool is
  // the typical case.
  if (nonTerminal.length === 0) {
    const terminal = plan.nodes.find((n) => n.id === plan.terminalNodeId);
    if (
      terminal?.kind === "tool" &&
      INLINE_FAST_TOOLS.has(terminal.toolId) &&
      terminal.dependsOn.length === 0
    ) {
      return { mode: "inline", reason: "single fast tool" };
    }
    return { mode: "queue", reason: "non-fast or non-tool terminal" };
  }

  // Case 2: one work node + one terminal synth.
  const work = nonTerminal[0]!;
  const terminal = plan.nodes.find((n) => n.id === plan.terminalNodeId)!;

  if (work.kind !== "tool") {
    return { mode: "queue", reason: "work node is not a tool" };
  }
  if (!INLINE_FAST_TOOLS.has(work.toolId)) {
    return { mode: "queue", reason: `tool ${work.toolId} not inline-fast` };
  }
  if (work.dependsOn.length > 0) {
    return { mode: "queue", reason: "work node has upstream deps" };
  }
  if (
    terminal.kind === "synthesize" &&
    terminal.dependsOn.length === 1 &&
    terminal.dependsOn[0] === work.id
  ) {
    return { mode: "inline", reason: "single fast tool + synth" };
  }

  return { mode: "queue", reason: "shape not recognized as inline" };
}
