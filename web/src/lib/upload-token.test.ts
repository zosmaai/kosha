import { describe, expect, it } from "vitest";
import {
  hashUploadToken,
  issueUploadToken,
  listUploadTokens,
  newUploadToken,
  resolveUploadToken,
  revokeAllUploadTokens,
} from "./upload-token";

function fakePool(result: { rows?: unknown[]; rowCount?: number } = {}) {
  const queries: { sql: string; params: unknown[] }[] = [];
  return {
    queries,
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      return { rows: result.rows ?? [], rowCount: result.rowCount ?? 0 };
    },
  };
}

describe("upload tokens", () => {
  it("issues base64url tokens and stores only the hash", async () => {
    const pool = fakePool();
    const token = await issueUploadToken(pool as never, "u1");
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const insert = pool.queries[0];
    expect(insert.sql).toContain("INSERT INTO upload_tokens");
    expect(insert.params[0]).toBe("u1");
    expect(insert.params[1]).toBe(hashUploadToken(token));
    expect(insert.params[1]).not.toBe(token);
  });

  it("hashes are stable and token-specific", () => {
    const { token, hash } = newUploadToken();
    expect(hashUploadToken(token)).toBe(hash);
    expect(hashUploadToken(token + "x")).not.toBe(hash);
  });

  it("lists metadata newest-first without hashes", async () => {
    const pool = fakePool({ rows: [{ id: "t1", createdAt: new Date(0), revokedAt: null, lastUsedAt: null }] });
    const tokens = await listUploadTokens(pool as never, "u1");
    expect(tokens).toHaveLength(1);
    expect(pool.queries[0].sql).not.toContain("token_hash");
  });

  it("revokes only unrevoked tokens and reports the count", async () => {
    const pool = fakePool({ rowCount: 2 });
    expect(await revokeAllUploadTokens(pool as never, "u1")).toBe(2);
    expect(pool.queries[0].sql).toContain("revoked_at IS NULL");
  });

  it("resolves a live token to its owner, stamping last_used_at", async () => {
    const owner = { userId: "u1", entity: "arjun", email: "arjun@zosma.ai" };
    const pool = fakePool({ rows: [owner] });
    expect(await resolveUploadToken(pool as never, "tok")).toEqual(owner);
    const { sql, params } = pool.queries[0];
    expect(sql).toContain("revoked_at IS NULL");
    expect(sql).toContain("last_used_at = now()");
    expect(params[0]).toBe(hashUploadToken("tok"));
  });

  it("a revoked or unknown token resolves to null", async () => {
    const pool = fakePool({ rows: [] });
    expect(await resolveUploadToken(pool as never, "tok")).toBeNull();
  });
});
