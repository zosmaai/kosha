import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { exportEntity, formatJsonl, formatMarkdown, importJsonl, type ExportRow } from "../src/export-import";
import { FakeDb } from "./fakes";

const row: ExportRow = {
  id: "11111111-1111-4111-8111-111111111111",
  entity: "arjun",
  category: "fact",
  content: "Accounting closes on the 5th.",
  status: "active",
  superseded_by: null,
  provenance: { machine: "omarchy" },
  created_at: "2026-12-20T00:00:00Z",
  content_hash: "abc123",
};

describe("exportEntity", () => {
  it("queries the full chain per entity in created order", async () => {
    const db = new FakeDb(() => [
      { ...row, status: "superseded", superseded_by: "22222222-2222-4222-8222-222222222222" },
    ]);
    const rows = await exportEntity(db, "arjun");
    expect(rows[0].status).toBe("superseded");
    const call = db.calls[0];
    expect(call.sql).toContain("FROM memories m JOIN entities e");
    expect(call.sql).toContain("ORDER BY m.created_at");
    expect(call.params).toEqual(["arjun"]);
  });
});

describe("formatJsonl", () => {
  it("writes one JSON object per line with a trailing newline; empty export is empty", () => {
    expect(formatJsonl([row])).toBe(`${JSON.stringify(row)}\n`);
    expect(formatJsonl([])).toBe("");
  });
});

describe("formatMarkdown", () => {
  it("renders entity, counts and per-row fields", () => {
    const md = formatMarkdown([row]);
    expect(md).toContain("# kosha export — arjun");
    expect(md).toContain("1 memories (active: 1, superseded: 0)");
    expect(md).toContain("## fact — Accounting closes on the 5th.");
    expect(md).toContain("- id: 11111111-1111-4111-8111-111111111111");
    expect(md).toContain("- content_hash: abc123");
    expect(formatMarkdown([])).toBe("");
  });
});

describe("importJsonl", () => {
  const embed = async () => [0.1, 0.2, 0.3];

  function dbWith(handler: (sql: string, params?: unknown[]) => unknown[]): FakeDb {
    return new FakeDb((sql, params) => {
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      return handler(sql, params);
    });
  }

  it("inserts rows with original uuid, provenance, status and a recomputed hash", async () => {
    const db = dbWith(() => []);
    const report = await importJsonl({ db, embed, agentNames: [] }, [JSON.stringify(row)]);
    expect(report).toEqual({ inserted: 1, duplicates: 0 });
    const insert = db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
    expect(insert?.params?.[0]).toBe(row.id);
    expect(insert?.params?.[3]).toBe(row.content);
    expect(JSON.parse(String(insert?.params?.[5]))).toEqual(row.provenance);
    expect(insert?.params?.[6]).toBe("active");
    // The file's content_hash ("abc123") is not trusted; sha256(content) wins.
    expect(insert?.params?.[7]).toBe(createHash("sha256").update(row.content).digest("hex"));
  });

  it("dedupes on the recomputed hash, not the file's content_hash", async () => {
    const h = createHash("sha256").update(row.content).digest("hex");
    const twin = { ...row, id: "22222222-2222-4222-8222-222222222222", content_hash: "bogus" };
    const db = dbWith((sql, params) => {
      if (sql.includes("content_hash = $3")) {
        if (params?.[0] === row.id) return []; // first row: nothing exists yet
        // second row: dedupes only if the query carries the RECOMPUTED hash
        return params?.[2] === h ? [{ id: row.id }] : [];
      }
      return [];
    });
    const report = await importJsonl(
      { db, embed, agentNames: [] },
      [JSON.stringify(row), JSON.stringify(twin)],
    );
    expect(report).toEqual({ inserted: 1, duplicates: 1 });
  });

  it("skips a row whose uuid or active hash already exists", async () => {
    const db = dbWith((sql) => {
      if (sql.includes("content_hash = $3")) return [{ id: "existing" }];
      return [];
    });
    const report = await importJsonl({ db, embed, agentNames: [] }, [JSON.stringify(row)]);
    expect(report).toEqual({ inserted: 0, duplicates: 1 });
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("wires superseded_by after insert, never touching pre-existing rows", async () => {
    const chain = {
      ...row,
      id: "33333333-3333-4333-8333-333333333333",
      status: "superseded",
      superseded_by: "44444444-4444-4444-8444-444444444444",
    };
    const db = dbWith((sql) => {
      if (sql.includes("= ANY($1::uuid[])")) return [{ id: chain.superseded_by }];
      return [];
    });
    const report = await importJsonl({ db, embed, agentNames: [] }, [JSON.stringify(chain)]);
    expect(report.inserted).toBe(1);
    const update = db.calls.find((c) => c.sql.includes("UPDATE memories SET superseded_by"));
    expect(update?.params).toEqual([chain.superseded_by, chain.id]);
  });

  it("remaps a deduped supersession target to the surviving row", async () => {
    // Two [redacted] tombstones share one content_hash (sha256 of the marker);
    // on re-import the second dedupes against the first, and the original it
    // superseded must wire to the SURVIVING tombstone, not the dead file uuid.
    const tombA = { ...row, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", content: "[redacted]", content_hash: "tombhash" };
    const tombB = { ...row, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", content: "[redacted]", content_hash: "tombhash" };
    const secretA = { ...row, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", content: "secret one", status: "superseded", superseded_by: tombA.id };
    const secretB = { ...row, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", content: "secret two", status: "superseded", superseded_by: tombB.id };
    const db = dbWith((sql, params) => {
      if (sql.includes("content_hash = $3")) {
        // tombB's uuid is new, but its hash matches tombA (just inserted, active).
        return params?.[0] === tombB.id ? [{ id: tombA.id }] : [];
      }
      return [];
    });
    const report = await importJsonl(
      { db, embed, agentNames: [] },
      [JSON.stringify(tombA), JSON.stringify(tombB), JSON.stringify(secretA), JSON.stringify(secretB)],
    );
    expect(report).toEqual({ inserted: 3, duplicates: 1 });
    const updates = db.calls.filter((c) => c.sql.includes("UPDATE memories SET superseded_by"));
    expect(updates.length).toBe(2);
    for (const u of updates) expect(u.params?.[0]).toBe(tombA.id);
  });

  it("rejects a dangling superseded_by target with a clear error", async () => {
    const db = dbWith(() => []);
    await expect(
      importJsonl(
        { db, embed, agentNames: [] },
        [JSON.stringify({ ...row, status: "superseded", superseded_by: "99999999-9999-4999-8999-999999999999" })],
      ),
    ).rejects.toThrow(/superseded_by targets not found/);
  });

  it("rejects an active row that carries superseded_by", async () => {
    await expect(
      importJsonl(
        { db: new FakeDb(), embed, agentNames: [] },
        [JSON.stringify({ ...row, superseded_by: "22222222-2222-4222-8222-222222222222" })],
      ),
    ).rejects.toThrow(/line 1: active/);
  });

  it("rejects a superseded row without superseded_by", async () => {
    await expect(
      importJsonl({ db: new FakeDb(), embed, agentNames: [] }, [JSON.stringify({ ...row, status: "superseded" })]),
    ).rejects.toThrow(/line 1: superseded/);
  });

  it("rejects a bad line with its number", async () => {
    await expect(importJsonl({ db: new FakeDb(), embed, agentNames: [] }, ['{"id": "not-a-uuid"'])).rejects.toThrow(
      /line 1/,
    );
  });

  it("empty file is a no-op", async () => {
    const report = await importJsonl({ db: new FakeDb(), embed, agentNames: [] }, []);
    expect(report).toEqual({ inserted: 0, duplicates: 0 });
  });
});