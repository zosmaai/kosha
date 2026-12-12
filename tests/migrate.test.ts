import { describe, expect, it } from "vitest";
import { schemaSql } from "../src/migrate.js";

describe("schemaSql", () => {
  it("substitutes the embedding dimension", () => {
    const sql = schemaSql(1024);
    expect(sql).toContain("vector(1024)");
    expect(sql).not.toContain("__DIM__");
  });

  it("declares both memory tables and all three indexes", () => {
    const sql = schemaSql(768);
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS entities");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS memories");
    expect(sql).toContain("memories_hnsw");
    expect(sql).toContain("memories_fts");
    expect(sql).toContain("memories_scope");
    expect(sql).toContain("hnsw.iterative_scan = relaxed_order");
  });

  it("rejects a dimension outside 1..2000", () => {
    expect(() => schemaSql(0)).toThrow(/dimension/);
    expect(() => schemaSql(2001)).toThrow(/dimension/);
    expect(() => schemaSql(3.5)).toThrow(/dimension/);
  });
});
