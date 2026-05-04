/**
 * BrowserWorkflow persistence helpers.
 *
 * Handles saving newly-discovered workflows, loading existing ones,
 * and updating run counters after each Tier 2 replay.
 */

import { eq, sql } from "drizzle-orm";
import type { VariableDef, WorkflowStep } from "@/lib/browser-control/types";
import { db } from "@/lib/db";
import type { BrowserWorkflow } from "@/lib/db/schema";
import { browserWorkflow } from "@/lib/db/schema";

export type SaveWorkflowArgs = {
  name: string;
  intentDescription: string;
  targetDomain: string;
  additionalDomains: string[];
  steps: WorkflowStep[];
  variables: VariableDef[];
  createdByUserId: string;
};

/**
 * Saves a newly AI-discovered workflow. Starts with trustLevel "unverified".
 */
export async function saveWorkflow(
  args: SaveWorkflowArgs
): Promise<BrowserWorkflow> {
  const [row] = await db
    .insert(browserWorkflow)
    .values({
      name: args.name,
      intentDescription: args.intentDescription,
      targetDomain: args.targetDomain,
      additionalDomains: args.additionalDomains,
      steps: args.steps,
      variables: args.variables,
      source: "ai-discovered",
      trustLevel: "unverified",
      status: "active",
      scope: "global",
      scopeData: {},
      versionNumber: 1,
      createdByUserId: args.createdByUserId,
    })
    .returning();

  return row;
}

/**
 * Retrieves a workflow by id.
 */
export async function findWorkflowById(
  id: string
): Promise<BrowserWorkflow | null> {
  const row = await db.query.browserWorkflow.findFirst({
    where: eq(browserWorkflow.id, id),
  });
  return row ?? null;
}

/**
 * Increments runCount + successCount and bumps lastUsedAt after a successful replay.
 */
export async function updateWorkflowOnSuccess(
  workflowId: string
): Promise<void> {
  await db
    .update(browserWorkflow)
    .set({
      runCount: sql`${browserWorkflow.runCount} + 1`,
      successCount: sql`${browserWorkflow.successCount} + 1`,
      lastUsedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(browserWorkflow.id, workflowId));
}

/**
 * Increments runCount + failureCount after a failed replay.
 */
export async function updateWorkflowOnFailure(
  workflowId: string
): Promise<void> {
  await db
    .update(browserWorkflow)
    .set({
      runCount: sql`${browserWorkflow.runCount} + 1`,
      failureCount: sql`${browserWorkflow.failureCount} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(browserWorkflow.id, workflowId));
}

/**
 * Phase 4 — persists a self-healed workflow as a new version of the original.
 *
 * Steps are: original.steps[0..failedStepIndex) preserved + recoveredSteps appended.
 * The new row gets versionNumber+1, previousVersionId set, and resets trustLevel
 * to "unverified" (a recovered workflow must re-prove itself). The previous
 * version is marked status="archived" so matching queries skip it.
 */
export async function persistRecoveredWorkflow(args: {
  original: BrowserWorkflow;
  preservedSteps: WorkflowStep[];
  recoveredSteps: WorkflowStep[];
  recoveredVariables: VariableDef[];
  intentDescription?: string;
}): Promise<BrowserWorkflow> {
  const { original, preservedSteps, recoveredSteps, recoveredVariables } = args;

  const mergedSteps = [...preservedSteps, ...recoveredSteps];
  const mergedVariables = mergeVariableManifests(
    original.variables,
    recoveredVariables
  );

  const [inserted] = await db
    .insert(browserWorkflow)
    .values({
      name: original.name,
      intentDescription: args.intentDescription ?? original.intentDescription,
      targetDomain: original.targetDomain,
      additionalDomains: original.additionalDomains,
      steps: mergedSteps,
      variables: mergedVariables,
      source: "self-healed",
      scope: original.scope,
      scopeData: original.scopeData,
      versionNumber: original.versionNumber + 1,
      previousVersionId: original.id,
      trustLevel: "unverified",
      status: "active",
      runCount: 0,
      successCount: 0,
      failureCount: 0,
      lastUsedAt: new Date(),
      createdByUserId: original.createdByUserId,
    })
    .returning();

  // Archive the previous version so future matching queries skip it.
  await db
    .update(browserWorkflow)
    .set({ status: "archived", updatedAt: new Date() })
    .where(eq(browserWorkflow.id, original.id));

  return inserted;
}

/**
 * Merges two variable manifests by name. Existing definitions win on conflict
 * so a recovered run can't accidentally relax type/required constraints.
 */
function mergeVariableManifests(
  existing: VariableDef[],
  added: VariableDef[]
): VariableDef[] {
  const byName = new Map(existing.map((v) => [v.name, v]));
  for (const v of added) {
    if (!byName.has(v.name)) {
      byName.set(v.name, v);
    }
  }
  return Array.from(byName.values());
}
