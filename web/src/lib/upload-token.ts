import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";

/** 32 random bytes, base64url. Shown once; only the SHA-256 hash is stored. */
export function newUploadToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashUploadToken(token) };
}

export function hashUploadToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function issueUploadToken(
  pool: Pick<pg.Pool, "query">,
  userId: string,
): Promise<string> {
  const { token, hash } = newUploadToken();
  await pool.query(`INSERT INTO upload_tokens (user_id, token_hash) VALUES ($1, $2)`, [userId, hash]);
  return token;
}

export interface TokenMeta {
  id: string;
  createdAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}

export async function listUploadTokens(pool: Pick<pg.Pool, "query">, userId: string): Promise<TokenMeta[]> {
  const { rows } = await pool.query<{ id: string; createdAt: Date; revokedAt: Date | null; lastUsedAt: Date | null }>(
    `SELECT id, created_at AS "createdAt", revoked_at AS "revokedAt", last_used_at AS "lastUsedAt"
     FROM upload_tokens WHERE user_id = $1 ORDER BY created_at DESC`,
    [userId],
  );
  return rows;
}

export async function revokeAllUploadTokens(pool: Pick<pg.Pool, "query">, userId: string): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE upload_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId],
  );
  return rowCount ?? 0;
}

export interface TokenOwner {
  userId: string;
  entity: string;
  email: string;
}

/** Resolve a bearer token to its owner. Stamps last_used_at; revoked tokens never resolve. */
export async function resolveUploadToken(
  pool: Pick<pg.Pool, "query">,
  token: string,
): Promise<TokenOwner | null> {
  const { rows } = await pool.query<TokenOwner>(
    `UPDATE upload_tokens t SET last_used_at = now()
     FROM "user" u
     WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND u.id = t.user_id
     RETURNING t.user_id AS "userId", u.entity, u.email`,
    [hashUploadToken(token)],
  );
  return rows[0] ?? null;
}
