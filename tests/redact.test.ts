import { describe, expect, it } from "vitest";
import type { Db } from "../src/db";
import { MemoryNotActiveError, REDACTED_MARKER, redact } from "../src/redact";
import { FakeDb } from "./fakes";

const provenance = { session_id: null, machine: "web", cwd: "", model: null, by: "admin@x.com" };

/** Mirrors the real Db transaction: on throw, queries made inside it are
 *  rolled back (never observable in the calls list). */
function withRollback(db: FakeDb): FakeDb {
  const original = db.transaction.bind(db);
  db.transaction = async <T>(fn: (tx: Db) => Promise<T>): Promise<T> => {
    const mark = db.calls.length;
    try {
      return await original(fn);
    } catch (error) {
      db.calls.length = mark;
      throw error;
    }
  };
  return db;
}

function redactDb(found: boolean): FakeDb {
  return new FakeDb((sql) => {
    if (sql.includes("SELECT id, entity_id, category")) {
      return found ? [{ id: "m1", entity_id: "e1", category: "fact" }] : [];
    }
    if (sql.includes("INSERT INTO memories")) return [{ id: "tomb1" }];
    if (sql.includes("UPDATE memories SET status")) return [{ id: "m1" }]; // RETURNING id
    return [];
  });
}

describe("redact", () => {
  it("appends a [redacted] tombstone and supersedes the original", async () => {
    const db = redactDb(true);
    const result = await redact({ db, embed: async () => [0.1, 0.2, 0.3], provenance }, "m1");
    expect(result).toEqual({ tombstoneId: "tomb1" });
    const insert = db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
    expect(insert?.params?.[2]).toBe(REDACTED_MARKER);
    expect(JSON.parse(String(insert?.params?.[4]))).toMatchObject({ by: "admin@x.com", dedup: "skipped" });
    const update = db.calls.find((c) => c.sql.includes("UPDATE memories SET status"));
    expect(update?.params).toEqual(["tomb1", "m1"]);
  });

  it("throws MemoryNotActiveError when the memory is missing or already superseded", async () => {
    const error = await redact({ db: redactDb(false), embed: async () => [0.1], provenance }, "m1").catch((e) => e);
    expect(error).toBeInstanceOf(MemoryNotActiveError);
  });

  it("throws and leaves no tombstone when a concurrent supersede wins (UPDATE matches no row)", async () => {
    const db = withRollback(
      new FakeDb((sql) => {
        if (sql.includes("SELECT id, entity_id, category")) {
          return [{ id: "m1", entity_id: "e1", category: "fact" }];
        }
        if (sql.includes("INSERT INTO memories")) return [{ id: "tomb1" }];
        return []; // UPDATE ... RETURNING id: the original is no longer active.
      }),
    );
    await expect(
      redact({ db, embed: async () => [0.1], provenance }, "m1"),
    ).rejects.toThrow(/not found or already superseded/);
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });
});