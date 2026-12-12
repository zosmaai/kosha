import { describe, expect, it } from "vitest";
import type { KoshaConfig } from "../src/config";
import type { Verdict } from "../src/llm";
import { remember } from "../src/remember";
import { FakeDb } from "./fakes";

const cfg: KoshaConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  self: "arjun",
  agentNames: ["pm-agent"],
  allowedDomains: [],
};

const provenance = { session_id: "s1", machine: "omarchy", cwd: "/tmp", model: "claude" };
const embed = async () => [0.1, 0.2, 0.3];

/** Routes queries by SQL shape: entity upsert, candidate select, insert, update. */
function dbWith(rows: {
  entity?: string;
  candidates?: { id: string; content: string; category: string }[];
  inserted?: string;
}) {
  return new FakeDb((sql) => {
    if (sql.includes("INSERT INTO entities")) return [{ id: rows.entity ?? "e1" }];
    if (sql.includes("ORDER BY embedding")) return rows.candidates ?? [];
    if (sql.includes("INSERT INTO memories")) return [{ id: rows.inserted ?? "new" }];
    return [];
  });
}

describe("remember", () => {
  it("inserts when the judge says insert", async () => {
    const db = dbWith({ candidates: [{ id: "m1", content: "old", category: "fact" }] });
    const judge = async (): Promise<Verdict> => ({ action: "insert" });
    const result = await remember({ db, cfg, embed, judge, provenance }, { category: "fact", content: "new fact" });
    expect(result).toEqual({ action: "inserted", id: "new" });
    const insert = db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
    expect(insert?.params?.[0]).toBe("e1");
    expect(insert?.params?.[3]).toBe("[0.1,0.2,0.3]");
    expect(JSON.parse(String(insert?.params?.[4])).dedup).toBe("run");
  });

  it("stores provenance.by when the caller supplies one", async () => {
    let sent: unknown[] = [];
    const db = new FakeDb((sql, params) => {
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("ORDER BY embedding")) return [];
      if (sql.includes("INSERT INTO memories")) {
        sent = params ?? [];
        return [{ id: "new" }];
      }
      return [];
    });
    await remember(
      { db, cfg, embed, judge: async () => ({ action: "insert" }), provenance: { ...provenance, by: "arjun" } },
      { category: "fact", content: "Accounting closes on the 5th." },
    );
    expect(JSON.parse(sent[4] as string)).toMatchObject({ by: "arjun" });
  });

  it("only prefetches active memories of the same entity", async () => {
    const db = dbWith({});
    await remember({ db, cfg, embed, judge: async () => ({ action: "insert" }), provenance }, {
      category: "fact",
      content: "x",
    });
    const select = db.calls.find((c) => c.sql.includes("ORDER BY embedding"));
    expect(select?.sql).toContain("entity_id = $1");
    expect(select?.sql).toContain("status = 'active'");
    expect(select?.sql).toContain("LIMIT 8");
  });

  it("returns duplicate without writing", async () => {
    const db = dbWith({ candidates: [{ id: "m1", content: "old", category: "fact" }] });
    const result = await remember(
      { db, cfg, embed, judge: async (): Promise<Verdict> => ({ action: "duplicate", id: "m1" }), provenance },
      { category: "fact", content: "same" },
    );
    expect(result).toEqual({ action: "duplicate", id: "m1" });
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("supersedes the listed candidates in one transaction", async () => {
    const db = dbWith({
      candidates: [
        { id: "m1", content: "old", category: "howto" },
        { id: "m2", content: "older", category: "howto" },
      ],
      inserted: "new",
    });
    const result = await remember(
      { db, cfg, embed, judge: async (): Promise<Verdict> => ({ action: "supersede", ids: ["m1"] }), provenance },
      { category: "howto", content: "corrected" },
    );
    expect(result).toEqual({ action: "superseded", id: "new", superseded_ids: ["m1"] });
    const update = db.calls.find((c) => c.sql.includes("UPDATE memories"));
    expect(update?.params).toEqual(["new", ["m1"]]);
    expect(update?.sql).toContain("status = 'active'");
  });

  it("fails open when the judge throws: inserts with dedup skipped", async () => {
    const db = dbWith({ candidates: [{ id: "m1", content: "old", category: "fact" }] });
    const result = await remember(
      { db, cfg, embed, judge: async () => Promise.reject(new Error("boom")), provenance },
      { category: "fact", content: "x" },
    );
    expect(result.action).toBe("inserted");
    const insert = db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
    expect(JSON.parse(String(insert?.params?.[4])).dedup).toBe("skipped");
  });

  it("propagates embedding failures instead of writing", async () => {
    const db = dbWith({});
    await expect(
      remember(
        {
          db,
          cfg,
          embed: async () => Promise.reject(new Error("no endpoint")),
          judge: async () => ({ action: "insert" }),
          provenance,
        },
        { category: "fact", content: "x" },
      ),
    ).rejects.toThrow(/no endpoint/);
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("defaults the entity to config self and infers agent kind", async () => {
    const db = dbWith({});
    await remember(
      { db, cfg, embed, judge: async () => ({ action: "insert" }), provenance },
      { category: "fact", content: "x", entity: "PM-Agent" },
    );
    const upsert = db.calls.find((c) => c.sql.includes("INSERT INTO entities"));
    expect(upsert?.params).toEqual(["agent", "pm-agent"]);
  });

  it("throws when neither input.entity nor cfg.self is set", async () => {
    const noSelf = { ...cfg, self: undefined } as KoshaConfig;
    await expect(
      remember(
        { db: dbWith({}), cfg: noSelf, embed, judge: async () => ({ action: "insert" }), provenance },
        { category: "fact", content: "x" },
      ),
    ).rejects.toThrow("no entity");
  });
});
