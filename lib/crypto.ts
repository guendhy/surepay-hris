import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Application-level field encryption (AES-256-GCM) for government IDs and bank
 * account numbers. The database only ever stores ciphertext plus the last four
 * characters for masked display.
 *
 * Format: v1:<iv base64>:<auth tag base64>:<ciphertext base64>
 * Key:    FIELD_ENCRYPTION_KEY = 32 random bytes, base64
 *         (generate with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
 *
 * Key rotation: add a new key version (v2) here, re-encrypt with a one-off
 * script, then retire v1. See docs/SECURITY.md.
 */
const VERSION = "v1";

/** Reads the key, forgiving stray spaces, line breaks or quotes from copy-paste. */
function readKey(): { ok: true; key: Buffer } | { ok: false; reason: "missing" | "invalid"; bytes?: number } {
  const raw = (process.env.FIELD_ENCRYPTION_KEY ?? "").trim().replace(/^["']+|["']+$/g, "").replace(/\s+/g, "");
  if (!raw) return { ok: false, reason: "missing" };
  const buf = Buffer.from(raw, "base64");
  if (buf.length !== 32) return { ok: false, reason: "invalid", bytes: buf.length };
  return { ok: true, key: buf };
}

/** Whether field encryption is usable, for clear error messages (never reveals the key). */
export function encryptionKeyStatus(): "ok" | "missing" | "invalid" {
  const k = readKey();
  return k.ok ? "ok" : k.reason;
}

function key(): Buffer {
  const k = readKey();
  if (k.ok) return k.key;
  if (k.reason === "missing") throw new Error("Missing environment variable FIELD_ENCRYPTION_KEY. See .env.example.");
  throw new Error(`FIELD_ENCRYPTION_KEY must be 32 bytes, base64-encoded (got ${k.bytes} bytes).`);
}

export function encryptField(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptField(payload: string): string {
  const [version, iv, tag, ciphertext] = payload.split(":");
  if (version !== VERSION || !iv || !tag || !ciphertext) {
    throw new Error("Unrecognised encrypted value.");
  }
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString("utf8");
}

/** Last four alphanumeric characters, for "•••• 1234" display. */
export function lastFour(value: string): string {
  return value.replace(/[^0-9A-Za-z]/g, "").slice(-4);
}
