import { z } from "zod";

// ─── Subagent role library ────────────────────────────────────────────────
// Curated, validated set of roles a planner may assign to a subagent node.
// Each role has a base system prompt; per-node `instructions` are appended
// at dispatch time. Predictable identity, composable behavior — same shape
// Anthropic uses internally for structured subagent products.
export const SUBAGENT_ROLES = [
  "researcher",
  "writer",
  "code-reviewer",
  "data-analyst",
  "web-operator",
  "synthesizer",
] as const;

export type SubagentRole = (typeof SUBAGENT_ROLES)[number];

export const SubagentRoleSchema = z.enum(SUBAGENT_ROLES);

// ─── Plan node kinds ──────────────────────────────────────────────────────

export const PLAN_NODE_KINDS = [
  "tool",
  "subagent",
  "approval-gate",
  "synthesize",
] as const;
export type PlanNodeKind = (typeof PLAN_NODE_KINDS)[number];
export const PlanNodeKindSchema = z.enum(PLAN_NODE_KINDS);

// ─── Failure policy (subagent + tool nodes) ───────────────────────────────

export const NODE_FAILURE_POLICIES = [
  "fail-task",
  "continue-with-null",
] as const;
export type NodeFailurePolicy = (typeof NODE_FAILURE_POLICIES)[number];
export const NodeFailurePolicySchema = z.enum(NODE_FAILURE_POLICIES);

// ─── Per-kind node payloads ───────────────────────────────────────────────

export const ToolNodeSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("tool"),
  title: z.string().min(1),
  dependsOn: z.array(z.string()).default([]),
  toolId: z.string().min(1),
  toolInput: z.record(z.string(), z.unknown()).default({}),
  onFailure: NodeFailurePolicySchema.default("fail-task"),
});

export const SubagentNodeSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("subagent"),
  title: z.string().min(1),
  dependsOn: z.array(z.string()).default([]),
  role: SubagentRoleSchema,
  instructions: z.string().min(1),
  allowedToolIds: z.array(z.string()).default([]),
  inputRefs: z.array(z.string()).default([]),
  maxToolCalls: z.number().int().min(1).max(20).default(5),
  routingHint: z
    .object({
      taskType: z.string().optional(),
      preferredQualities: z.array(z.string()).default([]),
    })
    .default({}),
  onFailure: NodeFailurePolicySchema.default("fail-task"),
});

export const ApprovalGateNodeSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("approval-gate"),
  title: z.string().min(1),
  dependsOn: z.array(z.string()).default([]),
  tier: z.enum(["hand-authored", "cached", "browser-use"]),
  rationale: z.string().min(1),
  summary: z.string().min(1),
  // Node id this gate guards. Set by planner or auto-injection.
  guardsNodeId: z.string().min(1),
});

export const SynthesizeNodeSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("synthesize"),
  title: z.string().min(1),
  dependsOn: z.array(z.string()).default([]),
  role: z.literal("synthesizer").default("synthesizer"),
  instructions: z.string().min(1),
  inputRefs: z.array(z.string()).default([]),
  routingHint: z
    .object({
      taskType: z.string().optional(),
      preferredQualities: z.array(z.string()).default([]),
    })
    .default({}),
});

export const PlanNodeSchema = z.discriminatedUnion("kind", [
  ToolNodeSchema,
  SubagentNodeSchema,
  ApprovalGateNodeSchema,
  SynthesizeNodeSchema,
]);

export type PlanNode = z.infer<typeof PlanNodeSchema>;
export type ToolNode = z.infer<typeof ToolNodeSchema>;
export type SubagentNode = z.infer<typeof SubagentNodeSchema>;
export type ApprovalGateNode = z.infer<typeof ApprovalGateNodeSchema>;
export type SynthesizeNode = z.infer<typeof SynthesizeNodeSchema>;

// ─── Plan ─────────────────────────────────────────────────────────────────

export const PlanMetadataSchema = z
  .object({
    recentFiles: z
      .array(
        z.object({
          name: z.string(),
          url: z.string(),
          mediaType: z.string(),
        })
      )
      .default([]),
    routerHints: z
      .object({
        taskType: z.string().optional(),
        preferredQualities: z.array(z.string()).default([]),
      })
      .default({}),
  })
  .default({});

export const TaskPlanSchema = z.object({
  version: z.literal(1),
  nodes: z.array(PlanNodeSchema).min(1).max(40),
  terminalNodeId: z.string().min(1),
  metadata: PlanMetadataSchema,
});

export type TaskPlan = z.infer<typeof TaskPlanSchema>;

// ─── Validation ───────────────────────────────────────────────────────────

export type PlanValidationError = {
  code:
    | "duplicate-id"
    | "missing-dep"
    | "cycle"
    | "unknown-terminal"
    | "unreachable-terminal"
    | "gate-target-missing"
    | "synth-not-terminal"
    | "synth-must-be-terminal-only"
    | "tool-id-empty";
  message: string;
  nodeId?: string;
};

const TIER_THREE_TOOL_IDS = new Set(["web-automation"]);

/**
 * Validate a TaskPlan: structural (zod) + semantic (DAG, deps, terminal,
 * gate auto-injection). Returns a new plan with auto-injected gates;
 * does NOT mutate the input.
 */
export function validatePlan(rawPlan: unknown): {
  ok: true;
  plan: TaskPlan;
} | {
  ok: false;
  errors: PlanValidationError[];
} {
  const parsed = TaskPlanSchema.safeParse(rawPlan);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((iss) => ({
        code: "tool-id-empty",
        message: `${iss.path.join(".")} ${iss.message}`,
      })),
    };
  }

  const plan = parsed.data;
  const errors: PlanValidationError[] = [];

  // 1. Unique ids
  const seen = new Set<string>();
  for (const n of plan.nodes) {
    if (seen.has(n.id)) {
      errors.push({
        code: "duplicate-id",
        message: `duplicate node id: ${n.id}`,
        nodeId: n.id,
      });
    }
    seen.add(n.id);
  }

  // 2. dependsOn references exist
  for (const n of plan.nodes) {
    for (const dep of n.dependsOn) {
      if (!seen.has(dep)) {
        errors.push({
          code: "missing-dep",
          message: `node ${n.id} depends on missing ${dep}`,
          nodeId: n.id,
        });
      }
    }
  }

  // 3. Terminal exists
  if (!seen.has(plan.terminalNodeId)) {
    errors.push({
      code: "unknown-terminal",
      message: `terminal node id ${plan.terminalNodeId} not found`,
    });
  }

  // 4. Synth nodes must be terminal-only (no node depends on them)
  const reverseDeps = new Map<string, string[]>();
  for (const n of plan.nodes) {
    for (const dep of n.dependsOn) {
      const arr = reverseDeps.get(dep) ?? [];
      arr.push(n.id);
      reverseDeps.set(dep, arr);
    }
  }
  for (const n of plan.nodes) {
    if (n.kind === "synthesize" && (reverseDeps.get(n.id)?.length ?? 0) > 0) {
      errors.push({
        code: "synth-must-be-terminal-only",
        message: `synthesize node ${n.id} cannot have downstream nodes`,
        nodeId: n.id,
      });
    }
  }

  // 5. Cycle detection via DFS
  const cycle = findCycle(plan.nodes);
  if (cycle) {
    errors.push({
      code: "cycle",
      message: `cycle detected: ${cycle.join(" -> ")}`,
    });
  }

  // 6. Reachability: every node should be reachable from the terminal (deps).
  if (seen.has(plan.terminalNodeId) && !cycle) {
    const reachable = collectReachable(plan.nodes, plan.terminalNodeId);
    const unreachable = plan.nodes.filter((n) => !reachable.has(n.id));
    if (unreachable.length > 0) {
      errors.push({
        code: "unreachable-terminal",
        message: `nodes not reachable from terminal: ${unreachable
          .map((n) => n.id)
          .join(",")}`,
      });
    }
  }

  // 7. Approval gate guardsNodeId must exist (after auto-injection it always will)
  for (const n of plan.nodes) {
    if (n.kind === "approval-gate" && !seen.has(n.guardsNodeId)) {
      errors.push({
        code: "gate-target-missing",
        message: `gate ${n.id} guards missing node ${n.guardsNodeId}`,
        nodeId: n.id,
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  // 8. Auto-inject approval gates before any tier-3 tool node that isn't gated.
  const withGates = autoInjectApprovalGates(plan);

  return { ok: true, plan: withGates };
}

function findCycle(nodes: PlanNode[]): string[] | null {
  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, [...n.dependsOn]);

  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  for (const n of nodes) color.set(n.id, WHITE);

  const stack: string[] = [];

  function dfs(id: string): string[] | null {
    color.set(id, GRAY);
    stack.push(id);
    for (const dep of adj.get(id) ?? []) {
      const c = color.get(dep);
      if (c === GRAY) {
        // cycle: dep -> ... -> id -> dep
        const idx = stack.indexOf(dep);
        return [...stack.slice(idx), dep];
      }
      if (c === WHITE) {
        const found = dfs(dep);
        if (found) return found;
      }
    }
    stack.pop();
    color.set(id, BLACK);
    return null;
  }

  for (const n of nodes) {
    if (color.get(n.id) === WHITE) {
      const found = dfs(n.id);
      if (found) return found;
    }
  }
  return null;
}

function collectReachable(nodes: PlanNode[], terminalId: string): Set<string> {
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const visited = new Set<string>();

  function visit(id: string): void {
    if (visited.has(id)) return;
    visited.add(id);
    const n = byId.get(id);
    if (!n) return;
    for (const dep of n.dependsOn) visit(dep);
  }

  visit(terminalId);
  return visited;
}

function autoInjectApprovalGates(plan: TaskPlan): TaskPlan {
  const newNodes: PlanNode[] = [];
  let gateCounter = 0;
  const existingGateTargets = new Set(
    plan.nodes
      .filter((n): n is ApprovalGateNode => n.kind === "approval-gate")
      .map((n) => n.guardsNodeId)
  );

  for (const n of plan.nodes) {
    if (
      n.kind === "tool" &&
      TIER_THREE_TOOL_IDS.has(n.toolId) &&
      !existingGateTargets.has(n.id)
    ) {
      const gateId = `auto-gate-${++gateCounter}-${n.id}`;
      const gate: ApprovalGateNode = {
        id: gateId,
        kind: "approval-gate",
        title: `Approve: ${n.title}`,
        dependsOn: [...n.dependsOn],
        tier: "browser-use",
        rationale: `Tool ${n.toolId} performs live browser automation and requires explicit approval before running.`,
        summary: n.title,
        guardsNodeId: n.id,
      };
      newNodes.push(gate);
      // Rewrite n.dependsOn to depend on the gate
      newNodes.push({ ...n, dependsOn: [gateId] });
    } else {
      newNodes.push(n);
    }
  }

  return { ...plan, nodes: newNodes };
}

// ─── Topo sort into generations ───────────────────────────────────────────

/**
 * Topologically sort plan nodes into generations. Nodes within a generation
 * have no dependencies on each other (run in parallel via Promise.all);
 * generations run in sequence.
 */
export function toGenerations(plan: TaskPlan): PlanNode[][] {
  const byId = new Map(plan.nodes.map((n) => [n.id, n] as const));
  const remaining = new Set(plan.nodes.map((n) => n.id));
  const done = new Set<string>();
  const generations: PlanNode[][] = [];

  while (remaining.size > 0) {
    const ready: PlanNode[] = [];
    for (const id of remaining) {
      const n = byId.get(id);
      if (!n) continue;
      if (n.dependsOn.every((d) => done.has(d))) {
        ready.push(n);
      }
    }
    if (ready.length === 0) {
      throw new Error("toGenerations: dependency cycle detected");
    }
    for (const n of ready) {
      done.add(n.id);
      remaining.delete(n.id);
    }
    generations.push(ready);
  }

  return generations;
}
