# 08 — Credentials and Sessions

This module is the most security-critical part of the feature. **Every implementation decision here is in service of one rule: credentials never enter any AI surface.**

This document covers:

1. The encryption scheme.
2. The credential injector — the only code that handles credential values.
3. Session persistence and reuse.
4. The first-run UX for collecting credentials.

Sources:
- `lib/browser-control/credentials/vault.ts` — encrypt/decrypt
- `lib/browser-control/credentials/inject.ts` — DOM injection (no AI exposure)
- `lib/browser-control/credentials/prompt.ts` — first-run collection UI
- `lib/browser-control/sessions/persist.ts` — save cookies
- `lib/browser-control/sessions/restore.ts` — apply cookies before run
- `lib/browser-control/sessions/validate.ts` — detect expiry

---

## The hard rule

**Credentials never appear in:**

- Any LLM prompt (system, user, tool result, structured input)
- Any model context window (Mastra agents, OI tools, model router)
- Any `console.log`, `ctx.emit`, or progress event payload
- Any `WorkflowRun.errorSummary` or other DB column outside `PlatformCredential`
- Any chat message or stored chat history
- Any sub-tool input (e.g., never `code_execution.input.creds = {...}`)

The only pathway from vault to DOM is:

```
PlatformCredential row
  → vault.decrypt(ciphertext, iv, authTag)  [in-memory string, never logged]
  → inject.fillByField(...)                  [calls page.fill() directly]
  → DOM
```

That entire chain runs in a code-only path with no AI invocation. After `page.fill()` returns, the in-memory plaintext goes out of scope and is garbage-collected. There is no caching, no return value, no replay.

---

## Encryption scheme: AES-256-GCM, server-managed key

### Key material

A single master key, 32 bytes, stored in the env var `CREDENTIAL_ENCRYPTION_KEY`. Hex-encoded (64 hex chars). Generated with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

The key is the same across all credential rows for a given `keyVersion`. This enables future key rotation: a new key is added with `keyVersion = 2`, new credentials encrypt with v2, old credentials remain decryptable with v1, and a background job re-encrypts at leisure.

> **Implementer note:** Vercel does not provide a built-in KMS at the same trust level as AWS KMS or GCP KMS. For v1, the env var is the source of truth. The key MUST be:
> - Set in Vercel Production env (encrypted at rest by Vercel).
> - Different per environment (Preview, Development, Production each get distinct keys).
> - Never logged. The `vault.ts` module reads it once at init and stores it in a non-exported module-scoped variable.
>
> A future improvement is to integrate Vercel's secrets wrapping or move to a dedicated KMS provider via the marketplace. Out of scope for v1.

### Encrypt and decrypt

```ts
// lib/browser-control/credentials/vault.ts

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGO = "aes-256-gcm";
const IV_LENGTH = 12;
const KEY_VERSION = 1;

let keyCache: Buffer | null = null;
function loadKey(): Buffer {
  if (keyCache) return keyCache;
  const hex = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error("CREDENTIAL_ENCRYPTION_KEY env var must be 32-byte hex (64 chars)");
  }
  keyCache = Buffer.from(hex, "hex");
  return keyCache;
}

export type Encrypted = { ciphertext: string; iv: string; authTag: string; keyVersion: number };

export function encrypt(plaintext: string): Encrypted {
  const key = loadKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: enc.toString("hex"),
    iv: iv.toString("hex"),
    authTag: authTag.toString("hex"),
    keyVersion: KEY_VERSION,
  };
}

export function decrypt(blob: Encrypted): string {
  const key = loadKey(); // future: select by blob.keyVersion
  const decipher = createDecipheriv(ALGO, key, Buffer.from(blob.iv, "hex"));
  decipher.setAuthTag(Buffer.from(blob.authTag, "hex"));
  const dec = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, "hex")),
    decipher.final(),
  ]);
  return dec.toString("utf8");
}
```

The plaintext is a JSON string of the credential bundle:

```ts
// the structure inside ciphertext, never serialized elsewhere
type CredentialBundle = {
  username?: string;
  password?: string;
  totpSecret?: string;        // optional; for TOTP-generated codes (server-side calculation)
  customFields?: Record<string, string>;  // platform-specific extras
};
```

---

## The credential injector

`lib/browser-control/credentials/inject.ts` is the only code that holds credential plaintext. It exposes a typed interface:

```ts
import type { Page } from "@playwright/test";

export type CredentialInjector = {
  fillUsername(args: FillArgs): Promise<void>;
  fillPassword(args: FillArgs): Promise<void>;
  fillTotp(args: { selector: string; platform: string; page: Page }): Promise<void>;
  fillCustom(args: { key: string; selector: string; platform: string; page: Page }): Promise<void>;
  fillByField(args: FillByFieldArgs): Promise<void>;       // generic dispatch used by orchestrator's tool
  fillOneTimeCode(args: { code: string; selector: string; page: Page }): Promise<void>;
};

type FillArgs = {
  selector: string;
  fallbacks?: string[];
  platform: string;
  page: Page;
};

type FillByFieldArgs = {
  field: "username" | "password" | "totp" | "custom";
  customKey?: string;
  selector: string;
  fallbacks?: string[];
  platform: string;
  page: Page;
};
```

### Implementation contract

```ts
// lib/browser-control/credentials/inject.ts

export function buildCredentialInjector(args: {
  userId: string;
}): CredentialInjector {
  const { userId } = args;

  async function loadBundle(platform: string): Promise<CredentialBundle> {
    const row = await db.query.platformCredential.findFirst({
      where: and(
        eq(platformCredential.userId, userId),
        eq(platformCredential.platformDomain, platform)
      ),
    });
    if (!row) throw new MissingCredentialError(platform);
    const plaintext = decrypt({
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.authTag,
      keyVersion: row.keyVersion,
    });
    return JSON.parse(plaintext);
  }

  async function fillField(page: Page, selector: string, fallbacks: string[], value: string) {
    const candidates = [selector, ...fallbacks];
    for (const sel of candidates) {
      try {
        const locator = page.locator(sel);
        await locator.waitFor({ state: "attached", timeout: 2000 });
        // Direct fill — value never appears in any log or tool result.
        await locator.fill(value);
        return;
      } catch {
        continue;
      }
    }
    throw new SelectorNotFoundError(selector, fallbacks);
  }

  return {
    async fillUsername({ selector, fallbacks = [], platform, page }) {
      const bundle = await loadBundle(platform);
      if (!bundle.username) throw new Error(`No username stored for ${platform}`);
      await fillField(page, selector, fallbacks, bundle.username);
    },
    async fillPassword({ selector, fallbacks = [], platform, page }) {
      const bundle = await loadBundle(platform);
      if (!bundle.password) throw new Error(`No password stored for ${platform}`);
      await fillField(page, selector, fallbacks, bundle.password);
    },
    async fillTotp({ selector, platform, page }) {
      const bundle = await loadBundle(platform);
      if (!bundle.totpSecret) throw new Error(`No TOTP secret stored for ${platform}`);
      const code = computeTotpCode(bundle.totpSecret); // RFC 6238
      await fillField(page, selector, [], code);
    },
    async fillCustom({ key, selector, platform, page }) {
      const bundle = await loadBundle(platform);
      const value = bundle.customFields?.[key];
      if (!value) throw new Error(`No custom field "${key}" for ${platform}`);
      await fillField(page, selector, [], value);
    },
    async fillOneTimeCode({ code, selector, page }) {
      // Used for user-supplied MFA codes (not stored).
      await fillField(page, selector, [], code);
    },
    async fillByField({ field, customKey, selector, fallbacks = [], platform, page }) {
      // dispatch — keep the surface simple
      if (field === "username") return this.fillUsername({ selector, fallbacks, platform, page });
      if (field === "password") return this.fillPassword({ selector, fallbacks, platform, page });
      if (field === "totp") return this.fillTotp({ selector, platform, page });
      if (field === "custom" && customKey) return this.fillCustom({ key: customKey, selector, platform, page });
      throw new Error(`Invalid credential field invocation: ${field}`);
    },
  };
}

class MissingCredentialError extends Error {
  constructor(public platform: string) {
    super(`No credentials stored for ${platform}`);
    this.name = "MissingCredentialError";
  }
}

class SelectorNotFoundError extends Error {
  constructor(public primary: string, public fallbacks: string[]) {
    super(`Selector not found: ${primary}`);
    this.name = "SelectorNotFoundError";
  }
}
```

Note what's NOT in this code:
- No `console.log` of bundle, value, or selector match.
- No return of the value to any caller.
- No telemetry that includes plaintext.

If a future contributor adds logging here, a code-review must reject it.

---

## First-run credential collection

When `MissingCredentialError` is thrown, the orchestrator must pause and ask the user.

```ts
// lib/browser-control/credentials/prompt.ts

export async function promptUserForCredentials(args: {
  platform: string;
  ctx: ToolContext;
}): Promise<void> {
  const { platform, ctx } = args;

  // Emit a UI event that opens a secure credential entry form in the chat.
  // The form sends the values back via a dedicated endpoint that writes
  // straight to the vault — values never pass through the chat message stream.
  ctx.emit({
    kind: "credential-required" as never,
    platform,
    label: deriveLabel(platform),
    fields: ["username", "password"],
  } as never);

  // Wait for the credential to be stored.
  await waitForCredentialStored({ platform, userId: ctx.session.user.id });
}
```

The credential entry form is implemented as an **AI Element** component (see [10-ui-transparency.md](./10-ui-transparency.md)) that POSTs to a dedicated route:

```
POST /api/(chat)/api/credentials/store
body: { platform, label, username, password, customFields? }
```

This route:

1. Validates the user's session.
2. Calls `vault.encrypt(JSON.stringify(bundle))`.
3. Upserts into `PlatformCredential` (uniqueIndex on userId+platform handles duplicates).
4. Returns 200.

**Critical**: this route's request handler does NOT log the body. The validation layer (zod parsing) errors must redact field values from any error message.

---

## Session persistence

Logging in is expensive (multiple page loads, MFA prompts, anti-bot challenges). The session persistence module saves cookies after a successful authenticated run and restores them at the start of the next run.

### Schema recap

`PlatformSession` row stores encrypted cookie state. See [02-database-schema.md](./02-database-schema.md).

### Save flow

After a workflow run completes (Tier 1, 2, or 3), the session module captures cookies and writes them:

```ts
// lib/browser-control/sessions/persist.ts

export async function persistSession(args: {
  userId: string;
  platformDomain: string;
  context: BrowserContext;
}) {
  const cookies = await args.context.cookies();
  // Filter to cookies for the target domain (and subdomains).
  const relevantCookies = cookies.filter((c) =>
    c.domain.endsWith(args.platformDomain) || c.domain.endsWith(`.${args.platformDomain}`)
  );
  if (relevantCookies.length === 0) return;

  const blob: SessionBlob = {
    cookies: relevantCookies,
    capturedAt: Date.now(),
  };

  const enc = encrypt(JSON.stringify(blob));
  // Compute expiry — soonest cookie expiry, capped at 14 days.
  const cookieExpiry = relevantCookies
    .map((c) => c.expires)
    .filter((e) => e > 0)
    .reduce((min, e) => Math.min(min, e), Infinity);
  const expiresAt = new Date(
    Math.min(
      Date.now() + 14 * 24 * 3600 * 1000,
      cookieExpiry === Infinity ? Date.now() + 14 * 24 * 3600 * 1000 : cookieExpiry * 1000
    )
  );

  await db
    .insert(platformSession)
    .values({
      userId: args.userId,
      platformDomain: args.platformDomain,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      keyVersion: enc.keyVersion,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [platformSession.userId, platformSession.platformDomain],
      set: {
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        authTag: enc.authTag,
        lastUsedAt: new Date(),
        expiresAt,
      },
    });
}
```

### Restore flow

Before the first navigation in a workflow run:

```ts
// lib/browser-control/sessions/restore.ts

export async function restoreSession(args: {
  userId: string;
  platformDomain: string;
  context: BrowserContext;
}): Promise<{ restored: boolean }> {
  const row = await db.query.platformSession.findFirst({
    where: and(
      eq(platformSession.userId, args.userId),
      eq(platformSession.platformDomain, args.platformDomain)
    ),
  });

  if (!row) return { restored: false };
  if (row.expiresAt < new Date()) return { restored: false };

  const plaintext = decrypt({
    ciphertext: row.ciphertext,
    iv: row.iv,
    authTag: row.authTag,
    keyVersion: row.keyVersion,
  });
  const blob = JSON.parse(plaintext) as SessionBlob;

  await args.context.addCookies(blob.cookies);
  return { restored: true };
}
```

### Validation flow

After restoring, the workflow attempts its first navigation. If the platform redirects to a login page (URL contains `/login`, `/signin`, `/auth`), the session has expired:

```ts
// lib/browser-control/sessions/validate.ts

export function isOnLoginPage(url: string): boolean {
  return /\/(login|signin|sign-in|auth|account\/login)/i.test(new URL(url).pathname);
}
```

When detected:

1. Discard the saved session row (delete or mark expired).
2. Trigger the credential-injection login flow (Tier 2: dedicated `credential_fill` steps; Tier 3: agent observes login form and acts).
3. Continue the workflow.
4. After success, save fresh session cookies.

This re-auth is **transparent to the user**. They see one extra step in the progress UI ("Signing in") but no manual intervention is needed.

---

## What about OAuth / SSO?

Out of scope for v1. The current model assumes username + password (with optional MFA). Implementations should structure the vault and injector so that OAuth tokens could be added later as additional `customFields` keys, but no OAuth flow logic ships in v1.

---

## Audit logging

For v1, no separate audit log table for credential reads. Every credential decrypt produces a `WorkflowRun` row that implicitly attests to credential use (via the workflow's variable manifest). Future enterprise compliance work will likely require explicit audit logs — design the injector so adding a `recordAccess(userId, platform, runId)` call later is one line.

---

## Threat model summary

| Threat | Mitigation |
|---|---|
| LLM exfiltration via prompt injection | Credentials never enter any prompt or tool result. |
| LLM exfiltration via the agent reasoning over saved credentials | The agent has a tool (`credential_inject`) that takes only field type + selector. It cannot specify or read values. |
| Stored credential leak via DB compromise | AES-256-GCM with key in env. DB-only access does not yield plaintext. |
| Encryption key leak | Per-environment keys; rotation via `keyVersion` column; key never logged or sent over wire. |
| Cookie theft via persisted session | Cookies are encrypted at rest. Restored only into the same user's Browserbase session. Expire automatically. |
| Replay of someone else's credentials | Vault rows are scoped to `userId` — no global lookup. The injector requires `userId` from the authenticated session. |
| Logging plaintext | No logging in vault.ts or inject.ts. Code review explicitly checks for added logs. |
| MFA bypass | TOTP codes are computed server-side from the stored secret; one-time codes from external systems prompt the user. |

---

## Implementer checklist for this module

- [ ] `CREDENTIAL_ENCRYPTION_KEY` env var documented in `.env.example` (or whatever the project uses).
- [ ] `vault.encrypt` / `vault.decrypt` implemented with no logging.
- [ ] `inject.ts` exports the typed `CredentialInjector` factory.
- [ ] `inject.ts` has zero `console.*` calls.
- [ ] No file outside `credentials/` and `sessions/` calls `vault.decrypt`.
- [ ] `POST /api/credentials/store` route exists with no body logging.
- [ ] `prompt.ts` emits UI events that drive a dedicated AI Element form (NOT a chat message round-trip).
- [ ] `restore.ts` skips expired sessions.
- [ ] `persist.ts` filters cookies by domain.
- [ ] `validate.ts` detects login pages and triggers re-auth.
- [ ] Lint rule (or grep check) prohibits `console.log` in `lib/browser-control/credentials/` and `sessions/`.
