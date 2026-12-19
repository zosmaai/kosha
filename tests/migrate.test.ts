import { describe, expect, it } from "vitest";
import { schemaSql } from "../src/migrate";
import { runMigrations } from "../scripts/migrate";
import { FakeDb } from "./fakes";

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

describe("runMigrations", () => {
  it("adds the bio column only after the schema has created entities (fresh-DB safe)", async () => {
    const db = new FakeDb();
    await runMigrations(db, 768);
    const sqls = db.calls.map((c) => c.sql);
    const create = sqls.findIndex((s) => s.includes("CREATE TABLE IF NOT EXISTS entities"));
    const alter = sqls.findIndex((s) => s.includes("ADD COLUMN IF NOT EXISTS bio"));
    expect(create).toBeGreaterThan(-1);
    expect(alter).toBeGreaterThan(create);
  });

  it("skips the token rename when agent_tokens already exists (or on a fresh DB)", async () => {
    const db = new FakeDb();
    await runMigrations(db, 768);
    expect(db.calls.some((c) => c.sql.includes("RENAME TO agent_tokens"))).toBe(false);
  });

  it("adds content_hash after the schema has created memories (fresh-DB safe)", async () => {
    const db = new FakeDb();
    await runMigrations(db, 768);
    const sqls = db.calls.map((c) => c.sql);
    const create = sqls.findIndex((s) => s.includes("CREATE TABLE IF NOT EXISTS memories"));
    const alter = sqls.findIndex((s) => s.includes("ADD COLUMN IF NOT EXISTS content_hash"));
    expect(create).toBeGreaterThan(-1);
    expect(alter).toBeGreaterThan(create);
  });

  it("adds the sources.schedule column after the schema has created sources (fresh-DB safe)", async () => {
    const db = new FakeDb();
    await runMigrations(db, 768);
    const sqls = db.calls.map((c) => c.sql);
    const create = sqls.findIndex((s) => s.includes("CREATE TABLE IF NOT EXISTS sources"));
    const alter = sqls.findIndex((s) => s.includes("ADD COLUMN IF NOT EXISTS schedule"));
    expect(create).toBeGreaterThan(-1);
    expect(alter).toBeGreaterThan(create);
  });
});
