import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Db } from "./db";

export const SECRETS_KEY_ENV = "KOSHA_SECRETS_KEY";

/** Master key: 32 bytes of hex from env. Env-only by design — the store's
 *  point is that plaintext and the key never share a config file (spec §D0). */
export function loadSecretsKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const raw = env[SECRETS_KEY_ENV] ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error(
      `kosha secrets: ${SECRETS_KEY_ENV} must be 64 hex chars (32 bytes); got ${raw === "" ? "no value" : "a malformed value"}`,
    );
  }
  return Buffer.from(raw, "hex");
}

/** AES-256-GCM envelope: base64(iv[12] ‖ authTag[16] ‖ ciphertext). */
export function encryptSecret(key: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

export function decryptSecret(key: Buffer, blob: string): string {
  const raw = Buffer.from(blob, "base64");
  if (raw.length < 29) throw new Error("kosha secrets: blob is too short to be a valid envelope");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

/** Upsert an encrypted secret. Only the base64 envelope is a query parameter —
 *  the plaintext never reaches the row. */
export async function setSecret(db: Db, key: Buffer, name: string, value: string): Promise<void> {
  if (value === "") throw new Error("kosha secrets: refusing to store an empty value");
  await db.query(
    `INSERT INTO secrets (name, blob) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET blob = EXCLUDED.blob, updated_at = now()`,
    [name, encryptSecret(key, value)],
  );
}

export async function getSecret(db: Db, key: Buffer, name: string): Promise<string | undefined> {
  const rows = await db.query<{ blob: string }>("SELECT blob FROM secrets WHERE name = $1", [name]);
  if (rows.length === 0) return undefined;
  return decryptSecret(key, rows[0].blob);
}
