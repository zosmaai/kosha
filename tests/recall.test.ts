import { describe, expect, it } from "vitest";
import { recall } from "../src/recall";
import { FakeDb } from "./fakes";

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
  return new FakeDb((sql) =>
    sql.includes("<=>") ? vectorRows : sql.includes("memory_edges") ? [] : ftsRows,
  );
}

function linkedRow(id: string, content: string, status: string, supersededBy: string | null) {
  return { ...hit(id, content), status, superseded_by: supersededBy };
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

  it("reranks the top-20 pool and appends overflow in RRF order", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => hit(`h${String(i + 1).padStart(2, "0")}`, `c${i}`));
    const db = dbWith([], rows);
    const seen: string[] = [];
    const rerank = async (input: { query: string; hits: { id: string; text: string }[] }) => {
      seen.push(...input.hits.map((h) => h.id));
      return input.hits.map((h, i) => ({ id: h.id, score: i }));
    };
    const results = await recall(
      { db, embed: async () => Promise.reject(new Error("down")), rerank },
      { query: "q", limit: 25 },
    );
    expect(seen).toHaveLength(20);
    expect(seen[0]).toBe("h01");
    const ids = results.map((r) => r.id);
    expect(ids).toHaveLength(25);
    expect(ids.slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, i) => `h${String(20 - i).padStart(2, "0")}`));
    expect(ids.slice(20)).toEqual(["h21", "h22", "h23", "h24", "h25"]);
  });

  it("keeps RRF order on tied rerank scores", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => hit(`h${String(i + 1).padStart(2, "0")}`, `c${i}`));
    const db = dbWith([], rows);
    const rerank = async (input: { hits: { id: string }[] }) => input.hits.map((h) => ({ id: h.id, score: 1 }));
    const results = await recall(
      { db, embed: async () => Promise.reject(new Error("down")), rerank },
      { query: "q", limit: 25 },
    );
    expect(results.map((r) => r.id)).toEqual(Array.from({ length: 25 }, (_, i) => `h${String(i + 1).padStart(2, "0")}`));
  });

  it("never drops a pool hit the reranker missed", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => hit(`h${String(i + 1).padStart(2, "0")}`, `c${i}`));
    const db = dbWith([], rows);
    const rerank = async () => [
      { id: "h03", score: 2 },
      { id: "h01", score: 1 },
    ];
    const results = await recall(
      { db, embed: async () => Promise.reject(new Error("down")), rerank },
      { query: "q", limit: 25 },
    );
    const ids = results.map((r) => r.id);
    expect(ids.slice(0, 2)).toEqual(["h03", "h01"]);
    expect(ids.slice(2, 20)).toEqual(["h02", "h04", "h05", "h06", "h07", "h08", "h09", "h10", "h11", "h12", "h13", "h14", "h15", "h16", "h17", "h18", "h19", "h20"]);
    expect(ids.slice(20)).toEqual(["h21", "h22", "h23", "h24", "h25"]);
  });

  it("keeps RRF order when reranking fails", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => hit(`h${i + 1}`, `c${i}`));
    const db = dbWith([], rows);
    const rerank = async (): Promise<{ id: string; score: number }[]> => Promise.reject(new Error("down"));
    const results = await recall({ db, embed: async () => Promise.reject(new Error("down")), rerank }, { query: "q", limit: 5 });
    expect(results.map((r) => r.id)).toEqual(["h1", "h2", "h3", "h4", "h5"]);
  });

  it("folds related neighbors of top hits into the fusion", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("<=>")) return [hit("a", "alpha")];
      if (sql.includes("memory_edges")) return [{ from_id: "a", to_memory_id: "c" }];
      if (sql.includes("m.id = ANY")) return [linkedRow("c", "gamma", "active", null)];
      return [];
    });
    const results = await recall({ db, embed }, { query: "alpha" });
    expect(results.map((r) => r.id).sort()).toEqual(["a", "c"]);
    const neighbor = db.calls.find((c) => c.sql.includes("m.id = ANY"));
    expect(neighbor?.sql).not.toMatch(/AND\s*$/); // unscoped: no trailing AND
    const edge = db.calls.find((c) => c.sql.includes("memory_edges"));
    expect(edge?.sql).toMatch(/ORDER BY/); // deterministic neighbor order regardless of PG plan
  });

  it("passes seed ids to the edge query and applies scope filters to neighbors", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("<=>")) return [hit("a", "alpha")];
      if (sql.includes("memory_edges")) return [{ from_id: "a", to_memory_id: "c" }];
      if (sql.includes("m.id = ANY")) return [linkedRow("c", "gamma", "active", null)];
      return [];
    });
    await recall({ db, embed }, { query: "alpha", entity: "arjun", category: "fact" });
    const edge = db.calls.find((c) => c.sql.includes("memory_edges"));
    expect(edge?.params?.[0]).toEqual(["a"]);
    const neighbor = db.calls.find((c) => c.sql.includes("m.id = ANY"));
    expect(neighbor?.sql).toContain("m.entity_id = (SELECT id FROM entities WHERE name = $2)");
    expect(neighbor?.sql).not.toContain("m.status = 'active'");
    expect(neighbor?.params?.slice(1)).toEqual(["arjun", "fact"]);
  });

  it("keeps fused results when link traversal fails", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("<=>")) return [hit("a", "alpha")];
      if (sql.includes("memory_edges")) throw new Error("edges table missing");
      return [];
    });
    const results = await recall({ db, embed }, { query: "alpha" });
    expect(results.map((r) => r.id)).toEqual(["a"]);
  });

  it("follows superseded_by chains to the active truth", async () => {
    const asked: string[][] = [];
    const db = new FakeDb((sql, params) => {
      if (sql.includes("<=>")) return [hit("a", "alpha")];
      if (sql.includes("memory_edges")) return [{ from_id: "a", to_memory_id: "d" }];
      if (sql.includes("m.id = ANY")) {
        const ids = params?.[0] as string[];
        asked.push(ids);
        if (ids.includes("d")) return [linkedRow("d", "old truth", "superseded", "e")];
        if (ids.includes("e")) return [linkedRow("e", "current truth", "superseded", "f")];
        if (ids.includes("f")) return [linkedRow("f", "newest truth", "active", null)];
      }
      return [];
    });
    const results = await recall({ db, embed }, { query: "alpha", scope: { gated: true, callerEntity: "dev-1", isAdmin: false } });
    expect(results.map((r) => r.id)).toEqual(["a", "f"]);
    expect(asked).toEqual([["d"], ["e"], ["f"]]);
    const neighbor = db.calls.find((c) => c.sql.includes("m.id = ANY"));
    expect(neighbor!.sql).toContain("e.visibility = 'public' OR e.name = $2 OR $3::boolean");
  });

  it("drops cyclic and dangling supersession chains", async () => {
    const db = new FakeDb((sql, params) => {
      if (sql.includes("<=>")) return [hit("a", "alpha")];
      if (sql.includes("memory_edges")) return [
        { from_id: "a", to_memory_id: "d" }, // dangling: superseded, no successor
        { from_id: "a", to_memory_id: "g" }, // cycle: g→h→g
      ];
      if (sql.includes("m.id = ANY")) {
        const ids = params?.[0] as string[];
        const rows = [];
        if (ids.includes("d")) rows.push(linkedRow("d", "dangling", "superseded", null));
        if (ids.includes("g")) rows.push(linkedRow("g", "g", "superseded", "h"));
        if (ids.includes("h")) rows.push(linkedRow("h", "h", "superseded", "g"));
        return rows;
      }
      return [];
    });
    const results = await recall({ db, embed }, { query: "alpha" });
    expect(results.map((r) => r.id)).toEqual(["a"]);
  });

  it("never mutates edges or memories during traversal", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("<=>")) return [hit("a", "alpha")];
      if (sql.includes("memory_edges")) return [{ from_id: "a", to_memory_id: "d" }];
      if (sql.includes("m.id = ANY")) return [linkedRow("d", "old", "superseded", "e"), linkedRow("e", "new", "active", null)];
      return [];
    });
    await recall({ db, embed }, { query: "alpha" });
    for (const call of db.calls) {
      expect(call.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
    }
  });

  it("drops pool hits scoring below minScore", async () => {
    const db = dbWith([], [hit("a", "alpha"), hit("b", "beta"), hit("c", "gamma")]);
    const rerank = async () => [
      { id: "a", score: 3 },
      { id: "b", score: 1 },
      { id: "c", score: 2 },
    ];
    const results = await recall({ db, embed, rerank, minScore: 2 }, { query: "q", limit: 5 });
    expect(results.map((r) => r.id)).toEqual(["a", "c"]);
  });

  it("thresholds only the reranked pool; overflow stays", async () => {
    // shortcut: overflow hits (beyond RERANK_POOL) are never reranked, so never thresholded;
    // limit defaults to 10 < 20. Upgrade only if a caller ever asks for limit > 20.
    const rows = Array.from({ length: 25 }, (_, i) => hit(`h${String(i + 1).padStart(2, "0")}`, `c${i}`));
    const db = dbWith([], rows);
    const rerank = async (input: { hits: { id: string }[] }) => input.hits.map((h) => ({ id: h.id, score: 0 }));
    const results = await recall(
      { db, embed: async () => Promise.reject(new Error("down")), rerank, minScore: 1 },
      { query: "q", limit: 25 },
    );
    expect(results.map((r) => r.id)).toEqual(Array.from({ length: 5 }, (_, i) => `h${String(21 + i).padStart(2, "0")}`));
  });

  it("weights one signal over the other in fusion", async () => {
    const db = dbWith([hit("a", "alpha")], [hit("b", "beta")]);
    const equal = await recall({ db, embed }, { query: "q", limit: 5 });
    expect(equal.map((r) => r.id)).toEqual(["a", "b"]); // 1/61 > 1/62
    const skewed = await recall({ db, embed, weights: [1, 2] }, { query: "q", limit: 5 });
    expect(skewed.map((r) => r.id)).toEqual(["b", "a"]); // 2/62 > 1/61
  });

  it("hides restricted entities from members when gated", async () => {
    const db = dbWith([], []);
    await recall({ db, embed }, { query: "books", scope: { gated: true, callerEntity: "dev-1", isAdmin: false } });
    const [vector, fts] = db.calls;
    for (const call of [vector, fts]) {
      expect(call.sql).toContain("e.visibility = 'public' OR e.name = $2 OR $3::boolean");
      expect(call.params?.[1]).toBe("dev-1");
      expect(call.params?.[2]).toBe(false);
    }
  });

  it("adds no visibility predicate when gating is off", async () => {
    const db = dbWith([], []);
    await recall({ db, embed }, { query: "books", scope: { gated: false, callerEntity: "dev-1", isAdmin: false } });
    expect(db.calls[0].sql).not.toContain("visibility");
  });
});

describe("recall filters (live memory)", () => {
  it("filters by entity kind in both searches", async () => {
    const db = dbWith([], []);
    await recall({ db, embed }, { query: "books", kind: "human" });
    expect(db.calls.length).toBeGreaterThanOrEqual(2); // hybrid + fts
    for (const call of db.calls) {
      expect(call.sql).toContain("entities WHERE kind");
      expect(call.params ?? []).toContain("human");
    }
  });

  it("filters by since", async () => {
    const db = dbWith([], []);
    await recall({ db, embed }, { query: "books", since: "2026-01-01" });
    expect(db.calls.some((call) => call.sql.includes("m.created_at >=") && (call.params ?? []).includes("2026-01-01"))).toBe(true);
  });

  it("skips the reranker when rerank is false", async () => {
    const db = dbWith([], [hit("a", "alpha"), hit("b", "beta")]); // rerank needs hits
    let reranked = 0;
    const rerank = async (input: { query: string; hits: { id: string; text: string }[] }) => {
      reranked += 1;
      return input.hits.map((h, i) => ({ id: h.id, score: i }));
    };
    await recall({ db, embed, rerank }, { query: "books", rerank: false });
    expect(reranked).toBe(0);
    await recall({ db, embed, rerank }, { query: "books" });
    expect(reranked).toBe(1);
  });
});
