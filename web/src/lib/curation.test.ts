import { describe, expect, it } from "vitest";
import { REDACTED_MARKER } from "@kosha/redact";
import { curationStats } from "./curation";

function fakePool(rowsFor: (sql: string) => unknown[]) {
  const calls: string[] = [];
  const pool = {
    query: async (sql: string) => {
      calls.push(sql);
      return { rows: rowsFor(sql) };
    },
  };
  return { pool: pool as never, calls };
}

describe("curationStats", () => {
  it("reads superseded chains, orphans and per-source counts", async () => {
    const { pool, calls } = fakePool((sql) => {
      if (sql.includes("superseded_by")) return [{ id: "m2", content: "old", superseded_by: "m3", successor_status: "active" }];
      if (sql.includes("NOT EXISTS")) return [{ n: 4 }];
      return [{ entity: "arjun", files: 2, inserted: 5, failed: 0 }];
    });
    const stats = await curationStats(pool);
    expect(stats.superseded).toHaveLength(1);
    expect(stats.orphans).toBe(4);
    expect(stats.sources[0]).toEqual({ entity: "arjun", files: 2, inserted: 5, failed: 0 });
    expect(calls).toHaveLength(3);
  });

  it("reports zero orphans when the count row is empty", async () => {
    const { pool } = fakePool(() => []);
    const stats = await curationStats(pool);
    expect(stats.orphans).toBe(0);
  });

  it("excludes rows redacted by a [redacted] tombstone from chains", async () => {
    const { pool, calls } = fakePool(() => []);
    await curationStats(pool);
    const chains = calls.find((sql) => sql.includes("superseded_by"));
    expect(chains).toContain("s.content <> $1");
  });

  it("hides superseded chains from restricted entities when gated", async () => {
    const calls: { sql: string; params?: unknown[] }[] = [];
    const pool = {
      query: async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        return { rows: [] };
      },
    } as never;
    await curationStats(pool, { gated: true, callerEntity: "dev-1", isAdmin: false });
    const chains = calls.find((c) => c.sql.includes("superseded_by"))!;
    expect(chains.sql).toContain("JOIN entities em ON em.id = m.entity_id");
    expect(chains.sql).toContain("em.visibility = 'public' OR em.name = $2 OR $3::boolean");
    expect(chains.params).toEqual([REDACTED_MARKER, "dev-1", false]);
  });
});
