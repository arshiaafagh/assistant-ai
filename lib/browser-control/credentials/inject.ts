/**
 * Credential injector — the only code that holds credential plaintext.
 *
 * Hard rules:
 * - No console.* anywhere in this file.
 * - Plaintext is never returned to a caller.
 * - Plaintext is never assigned to a property of any object that escapes this
 *   module's call graph.
 * - The only outbound use of the value is `locator.fill(value)`.
 *
 * The injector takes the BrowserPage interface from replay/selectors so it
 * works equally with stagehand v3's Page and a real Playwright Page.
 *
 * See 08-credentials-and-sessions.md.
 */

import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  type CredentialBundle,
  decrypt,
} from "@/lib/browser-control/credentials/vault";
import type { BrowserPage } from "@/lib/browser-control/replay/selectors";
import { db } from "@/lib/db";
import { platformCredential } from "@/lib/db/schema";

export class MissingCredentialError extends Error {
  readonly platform: string;
  constructor(platform: string) {
    super(`No credentials stored for ${platform}`);
    this.name = "MissingCredentialError";
    this.platform = platform;
  }
}

export class CredentialFieldNotFoundError extends Error {
  readonly primary: string;
  readonly fallbacks: string[];
  constructor(primary: string, fallbacks: string[]) {
    super(`Credential selector not found: ${primary}`);
    this.name = "CredentialFieldNotFoundError";
    this.primary = primary;
    this.fallbacks = fallbacks;
  }
}

type FillArgs = {
  selector: string;
  fallbacks: string[];
  platform: string;
  page: BrowserPage;
};

type FillByFieldArgs = {
  field: "username" | "password" | "totp" | "custom";
  customKey?: string;
  selector: string;
  fallbacks: string[];
  platform: string;
  page: BrowserPage;
};

export type CredentialInjector = {
  fillUsername: (args: FillArgs) => Promise<void>;
  fillPassword: (args: FillArgs) => Promise<void>;
  fillTotp: (args: Omit<FillArgs, "fallbacks">) => Promise<void>;
  fillCustom: (args: FillArgs & { key: string }) => Promise<void>;
  fillByField: (args: FillByFieldArgs) => Promise<void>;
  fillOneTimeCode: (args: {
    code: string;
    selector: string;
    page: BrowserPage;
  }) => Promise<void>;
  /** Whether a vault entry currently exists for this platform. Read-only. */
  hasCredentialFor: (platform: string) => Promise<boolean>;
};

const PER_CANDIDATE_TIMEOUT_MS = 2000;

async function fillField(
  page: BrowserPage,
  selector: string,
  fallbacks: string[],
  value: string
): Promise<void> {
  const candidates = [selector, ...fallbacks];

  const tryCandidate = async (sel: string): Promise<boolean> => {
    try {
      const found = await page.waitForSelector(sel, {
        state: "attached",
        timeout: PER_CANDIDATE_TIMEOUT_MS,
      });
      if (!found) {
        return false;
      }
      await page.locator(sel).fill(value);
      return true;
    } catch {
      return false;
    }
  };

  // Sequential — once a candidate succeeds we stop.
  // Reduce-promise pattern keeps biome's noAwaitInLoop happy.
  const result = await candidates.reduce<Promise<boolean>>(
    async (prev, sel) => {
      const filled = await prev;
      if (filled) {
        return true;
      }
      return tryCandidate(sel);
    },
    Promise.resolve(false)
  );

  if (!result) {
    throw new CredentialFieldNotFoundError(selector, fallbacks);
  }
}

async function loadBundle(
  userId: string,
  platform: string
): Promise<CredentialBundle> {
  const row = await db.query.platformCredential.findFirst({
    where: and(
      eq(platformCredential.userId, userId),
      eq(platformCredential.platformDomain, platform)
    ),
  });
  if (!row) {
    throw new MissingCredentialError(platform);
  }
  const plaintext = decrypt({
    ciphertext: row.ciphertext,
    iv: row.iv,
    authTag: row.authTag,
    keyVersion: row.keyVersion,
  });
  return JSON.parse(plaintext) as CredentialBundle;
}

// ── TOTP (RFC 6238) ──────────────────────────────────────────────────────────
// Server-side computation so user-stored TOTP secrets never need to round-trip
// through prompts. Implementation is minimal — no third-party dep.

const TOTP_PERIOD_SEC = 30;
const TOTP_DIGITS = 6;
const TOTP_DIGIT_MOD = 10 ** TOTP_DIGITS;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Decode(raw: string): Buffer {
  const cleaned = raw.replace(/=+$/u, "").toUpperCase().replace(/\s+/gu, "");
  const bits = [...cleaned]
    .map((c) => {
      const idx = BASE32_ALPHABET.indexOf(c);
      if (idx < 0) {
        throw new Error("Invalid base32 character in TOTP secret");
      }
      return idx.toString(2).padStart(5, "0");
    })
    .join("");
  const byteCount = Math.floor(bits.length / 8);
  const out = Buffer.alloc(byteCount);
  for (let i = 0; i < byteCount; i++) {
    out[i] = Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  }
  return out;
}

function computeTotpCode(secretBase32: string): string {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(Date.now() / 1000 / TOTP_PERIOD_SEC);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", key).update(buf).digest();
  const offset = (hmac.at(-1) ?? 0) & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % TOTP_DIGIT_MOD).padStart(TOTP_DIGITS, "0");
}

// ── Factory ──────────────────────────────────────────────────────────────────

export function buildCredentialInjector(args: {
  userId: string;
}): CredentialInjector {
  const { userId } = args;

  const injector: CredentialInjector = {
    async fillUsername({ selector, fallbacks, platform, page }) {
      const bundle = await loadBundle(userId, platform);
      if (!bundle.username) {
        throw new Error(`No username stored for ${platform}`);
      }
      await fillField(page, selector, fallbacks, bundle.username);
    },
    async fillPassword({ selector, fallbacks, platform, page }) {
      const bundle = await loadBundle(userId, platform);
      if (!bundle.password) {
        throw new Error(`No password stored for ${platform}`);
      }
      await fillField(page, selector, fallbacks, bundle.password);
    },
    async fillTotp({ selector, platform, page }) {
      const bundle = await loadBundle(userId, platform);
      if (!bundle.totpSecret) {
        throw new Error(`No TOTP secret stored for ${platform}`);
      }
      const code = computeTotpCode(bundle.totpSecret);
      await fillField(page, selector, [], code);
    },
    async fillCustom({ key, selector, fallbacks, platform, page }) {
      const bundle = await loadBundle(userId, platform);
      const value = bundle.customFields?.[key];
      if (!value) {
        throw new Error(`No custom field "${key}" for ${platform}`);
      }
      await fillField(page, selector, fallbacks, value);
    },
    async fillOneTimeCode({ code, selector, page }) {
      await fillField(page, selector, [], code);
    },
    fillByField({ field, customKey, selector, fallbacks, platform, page }) {
      if (field === "username") {
        return injector.fillUsername({ selector, fallbacks, platform, page });
      }
      if (field === "password") {
        return injector.fillPassword({ selector, fallbacks, platform, page });
      }
      if (field === "totp") {
        return injector.fillTotp({ selector, platform, page });
      }
      if (field === "custom" && customKey) {
        return injector.fillCustom({
          key: customKey,
          selector,
          fallbacks,
          platform,
          page,
        });
      }
      return Promise.reject(
        new Error(`Invalid credential field invocation: ${field}`)
      );
    },
    async hasCredentialFor(platform) {
      const row = await db.query.platformCredential.findFirst({
        where: and(
          eq(platformCredential.userId, userId),
          eq(platformCredential.platformDomain, platform)
        ),
      });
      return Boolean(row);
    },
  };

  return injector;
}
