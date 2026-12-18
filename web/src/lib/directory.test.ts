import { describe, expect, it } from "vitest";
import { entityKind, listEntities, setBio } from "./directory";

function fakePool() {
  const calls: { sql: string; params?: unknown[] }[] = [];
  const pool = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      return { rows: [{ name: "arjun", kind: "human", bio: "x", memory_count: 1 }] };
    },
  };
  return { pool: pool as never, calls };
}

describe("directory", () => {
  it("escapes LIKE metacharacters in q", async () => {
    const { pool, calls } = fakePool();
    await listEntities(pool, "50%_off");
    expect(calls[0].params?.[0]).toBe("%50\\%\\_off%");
    expect(calls[0].sql).toContain("ILIKE");
  });

  it("lists without a filter when q is empty", async () => {
    const { pool, calls } = fakePool();
    await listEntities(pool);
    expect(calls[0].sql).not.toContain("ILIKE");
  });

  it("setBio upserts so a first-time introducer gets a row", async () => {
    const { pool, calls } = fakePool();
    await setBio(pool, "arjun", "books");
    expect(calls[0].sql).toContain("ON CONFLICT (name) DO UPDATE SET bio = EXCLUDED.bio");
    expect(calls[0].params).toEqual(["arjun", "books", "human"]);
  });

  it("setBio inserts the given kind so agents are not recorded as human", async () => {
    const { pool, calls } = fakePool();
    await setBio(pool, "bot", "x", "agent");
    expect(calls[0].params).toEqual(["bot", "x", "agent"]);
  });

  it("entityKind infers agent from configured agent names", () => {
    expect(entityKind("Bot", ["bot"])).toBe("agent");
    expect(entityKind("Arjun", ["bot"])).toBe("human");
  });
});