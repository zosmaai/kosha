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

  it("adds the visibility column only after the schema has created entities (fresh-DB safe)", async () => {
    const db = new FakeDb();
    await runMigrations(db, 768);
    const sqls = db.calls.map((c) => c.sql);
    const create = sqls.findIndex((s) => s.includes("CREATE TABLE IF NOT EXISTS entities"));
    const alter = sqls.findIndex((s) => s.includes("ADD COLUMN IF NOT EXISTS visibility"));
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

  describe("replication role (Phase 8 / E1)", () => {
    const KEY = "KOSHA_DB_REPLICATION_PASSWORD";
    // backup-push grants must run on BOTH paths (fresh create + 42710 sync).
    const expectWalGrants = (sqls: string[]) => {
      expect(sqls.some((s) => s.includes("GRANT EXECUTE ON FUNCTION pg_backup_start(text, boolean), pg_backup_stop(boolean), pg_switch_wal() TO kosha_replicator"))).toBe(true);
      expect(sqls.some((s) => s.includes("GRANT pg_monitor TO kosha_replicator"))).toBe(true);
    };

    it("creates kosha_replicator when the password env is set", async () => {
      const prev = process.env[KEY];
      process.env[KEY] = "rep-pass'quoted";
      try {
        const db = new FakeDb();
        await runMigrations(db, 768);
        const sql = db.calls.map((c) => c.sql).find((s) => s.includes("CREATE ROLE kosha_replicator"));
        expect(sql).toBeDefined();
        // quote doubled, never injected raw
        expect(sql).toContain("LOGIN REPLICATION PASSWORD 'rep-pass''quoted'");
        expectWalGrants(db.calls.map((c) => c.sql));
      } finally {
        if (prev === undefined) delete process.env[KEY];
        else process.env[KEY] = prev;
      }
    });

    it("tolerates an existing role (duplicate_object 42710) and syncs the password", async () => {
      const prev = process.env[KEY];
      process.env[KEY] = "rep-pass";
      try {
        const db = new FakeDb((sql) => {
          if (sql.includes("CREATE ROLE kosha_replicator")) {
            const err = new Error("role already exists") as Error & { code: string };
            err.code = "42710";
            throw err;
          }
          return [];
        });
        await expect(runMigrations(db, 768)).resolves.toBeUndefined();
        const sqls = db.calls.map((c) => c.sql);
        expect(sqls.some((s) => s.includes("CREATE ROLE kosha_replicator"))).toBe(true);
        // 42710 on CREATE must not leave a changed password unapplied.
        expect(sqls.some((s) => s.includes("ALTER ROLE kosha_replicator"))).toBe(true);
        expectWalGrants(sqls);
      } finally {
        if (prev === undefined) delete process.env[KEY];
        else process.env[KEY] = prev;
      }
    });

    it("warns and skips when the password env is unset", async () => {
      const prev = process.env[KEY];
      delete process.env[KEY];
      try {
        const db = new FakeDb();
        await runMigrations(db, 768);
        expect(db.calls.map((c) => c.sql).some((s) => s.includes("CREATE ROLE"))).toBe(false);
      } finally {
        if (prev !== undefined) process.env[KEY] = prev;
      }
    });
  });
});
