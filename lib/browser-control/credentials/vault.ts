/**
 * Credential vault — AES-256-GCM encryption of credential blobs.
 *
 * Hard rule: this module NEVER logs plaintext, ciphertext, IV, auth tag,
 * or the master key. The only surface is encrypt() and decrypt().
 *
 * Master key: 32-byte hex from CREDENTIAL_ENCRYPTION_KEY env var.
 * Cached in a non-exported module-scoped Buffer so tests/runtime touch it once.
 *
 * Future: keyVersion column allows hot key rotation. v1 only emits keyVersion=1
 * and decrypts with the same key regardless of version.
 *
 * See 08-credentials-and-sessions.md.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGO = "aes-256-gcm";
const IV_LENGTH = 12;
const KEY_VERSION = 1;
const HEX_KEY_LENGTH = 64;

let keyCache: Buffer | null = null;

function loadKey(): Buffer {
  if (keyCache) {
    return keyCache;
  }
  const hex = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!hex || hex.length !== HEX_KEY_LENGTH) {
    throw new Error(
      "CREDENTIAL_ENCRYPTION_KEY env var must be 32-byte hex (64 chars)"
    );
  }
  keyCache = Buffer.from(hex, "hex");
  return keyCache;
}

export type Encrypted = {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
};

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
  const key = loadKey();
  const decipher = createDecipheriv(ALGO, key, Buffer.from(blob.iv, "hex"));
  decipher.setAuthTag(Buffer.from(blob.authTag, "hex"));
  const dec = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, "hex")),
    decipher.final(),
  ]);
  return dec.toString("utf8");
}

export type CredentialBundle = {
  username?: string;
  password?: string;
  totpSecret?: string;
  customFields?: Record<string, string>;
};
