import { describe, expect, it } from "vitest";
import { recall } from "../src/recall.js";
import { FakeDb } from "./fakes.js";

const embed = async () => [0.1, 0.2, 0.3];

function hit(id: string, content: string, category = "fact") {
  return {
    id,
    content,
    category,
    entity: "arjun",
    created_at: "2026-12-12T00:00:00Z",
    provenance: { session_id: "s1" },
  };
}

function dbWith(vectorRows: unknown[], ftsRows: unknown[]) {
  return new FakeDb((sql) => (sql.includes("<=>") ? vectorRows : ftsRows));
}

describe("recall", () => {
  it("fuses vector and full-text results", async () => {
    const db = dbWith([hit("a", "alpha"), hit("b", "beta")], [hit("b", "beta"), hit("c", "gamma")]);
    const results = await recall({ db, embed }, { query: "beta" });
    expect(results[0].id).toBe("b");
    expect(results.map((r) => r.id).sort()).toEqual(["a", "b", "c"]);
  });

  it("trips the limit", async () => {
    const db = dbWith([hit("a", "x"), hit("b", "y")], [hit("c", "z")]);
    const results = await recall({ db, embed }, { query: "x", limit: 2 });
    expect(results).toHaveLength(2);
  });

  it("applies status and filters inside both searches", async () => {
    const db = dbWith([], []);
    await recall({ db, embed }, { query: "books", entity: " Arjun ", category: "howto" });
    const [vector, fts] = db.calls;
    for (const call of [vector, fts]) {
      expect(call.sql).toContain("m.status = 'active'");
      expect(call.sql).toContain("FROM entities WHERE name = $2");
      expect(call.sql).toContain("m.category = $3");
      expect(call.params?.[1]).toBe("arjun");
      expect(call.params?.[2]).toBe("howto");
    }
    expect(vector.sql).toContain("<=>");
    expect(fts.sql).toContain("websearch_to_tsquery('english', $1)");
  });

  it("falls back to full-text only when embedding fails", async () => {
    const db = dbWith([], [hit("c", "gamma")]);
    const results = await recall(
      { db, embed: async () => Promise.reject(new Error("down")) },
      { query: "gamma" },
    );
    expect(results.map((r) => r.id)).toEqual(["c"]);
    expect(db.calls.some((c) => c.sql.includes("<=>"))).toBe(false);
  });

  it("returns an empty list when nothing matches", async () => {
    const db = dbWith([], []);
    expect(await recall({ db, embed }, { query: "nothing" })).toEqual([]);
  });
});
