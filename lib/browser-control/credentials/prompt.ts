/**
 * First-run credential collection.
 *
 * Hard rule: this module emits a UI event that drives an AI Element form
 * which POSTs straight to /api/credentials/store. Plaintext NEVER passes
 * through the chat message stream or the agent surface. We only watch for
 * the row to appear in the vault.
 *
 * No console.* calls in this file.
 *
 * See 08-credentials-and-sessions.md.
 */

import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { platformCredential } from "@/lib/db/schema";
import type { ToolContext } from "@/lib/tools/types";

const POLL_INTERVAL_MS = 1500;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

export class CredentialPromptTimeoutError extends Error {
  constructor(platform: string) {
    super(`Timed out waiting for credentials for ${platform}.`);
    this.name = "CredentialPromptTimeoutError";
  }
}

function deriveLabel(platform: string): string {
  // "linkedin.com" → "LinkedIn".
  const root = platform.split(".").at(-2) ?? platform;
  return root.charAt(0).toUpperCase() + root.slice(1);
}

export async function promptUserForCredentials(args: {
  platform: string;
  ctx: ToolContext;
  userId: string;
  timeoutMs?: number;
}): Promise<void> {
  const { platform, ctx, userId, timeoutMs = DEFAULT_TIMEOUT_MS } = args;

  ctx.emit({
    kind: "credential-required",
    platform,
    label: deriveLabel(platform),
    fields: ["username", "password"],
  });

  await waitForCredentialStored({ platform, userId, timeoutMs });
}

export async function waitForCredentialStored(args: {
  platform: string;
  userId: string;
  timeoutMs?: number;
}): Promise<void> {
  const { platform, userId, timeoutMs = DEFAULT_TIMEOUT_MS } = args;
  const deadline = Date.now() + timeoutMs;

  // Recursive promise-chain poller (avoids while-loop + noAwaitInLoop conflicts).
  const checkOnce = async (): Promise<boolean> => {
    const row = await db.query.platformCredential.findFirst({
      where: and(
        eq(platformCredential.userId, userId),
        eq(platformCredential.platformDomain, platform)
      ),
    });
    return Boolean(row);
  };

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });

  const loop = async (): Promise<void> => {
    if (await checkOnce()) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new CredentialPromptTimeoutError(platform);
    }
    await sleep(POLL_INTERVAL_MS);
    return loop();
  };

  await loop();
}
