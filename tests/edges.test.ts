import { describe, expect, it } from "vitest";
import { linkStored } from "../src/edges";
import { FakeDb } from "./fakes";

const edges = (db: FakeDb) => db.calls.filter((c) => c.sql.includes("INSERT INTO memory_edges"));

describe("linkStored", () => {
  it("does nothing for zero memories", async () => {
    const db = new FakeDb();
    await linkStored(db, "p1", []);
    expect(db.calls).toHaveLength(0);
  });

  it("emits derives-from for every memory when a packet is given", async () => {
    const db = new FakeDb();
    await linkStored(db, "p1", ["m1", "m2"]);
    const derives = edges(db).filter((c) => c.params?.[2] === "derives-from");
    expect(derives.map((c) => c.params)).toEqual([
      ["m1", "p1", "derives-from"],
      ["m2", "p1", "derives-from"],
    ]);
  });

  it("links memories whose embedding cosine clears the threshold", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id, embedding")) return [
        { id: "m1", embedding: "[1,0]" },
        { id: "m2", embedding: "[0.9,0.1]" },
        { id: "m3", embedding: "[0,1]" },
      ];
      return [];
    });
    await linkStored(db, null, ["m1", "m2", "m3"]);
    const related = edges(db).filter((c) => c.params?.[2] === "related");
    expect(related.map((c) => c.params)).toEqual([["m1", "m2", "related"]]);
  });

  it("links at exactly the threshold (cosine >= 0.8)", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id, embedding")) return [
        { id: "m1", embedding: "[1,0]" },
        { id: "m2", embedding: "[0.8,0.6]" },
      ];
      return [];
    });
    await linkStored(db, null, ["m1", "m2"]);
    expect(edges(db)).toHaveLength(1);
  });

  it("emits related pairs in canonical order regardless of row order", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id, embedding")) return [
        { id: "m2", embedding: "[0.9,0.1]" },
        { id: "m1", embedding: "[1,0]" },
      ];
      return [];
    });
    await linkStored(db, null, ["m2", "m1"]);
    const related = edges(db).filter((c) => c.params?.[2] === "related");
    expect(related.map((c) => c.params)).toEqual([["m1", "m2", "related"]]);
  });

  it("skips the embedding query for a single memory", async () => {
    const db = new FakeDb();
    await linkStored(db, null, ["m1"]);
    expect(db.calls.some((c) => c.sql.includes("SELECT id, embedding"))).toBe(false);
  });
});
