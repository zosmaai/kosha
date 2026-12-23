import { describe, expect, it } from "vitest";
import { profile } from "../src/profile";
import { FakeDb } from "./fakes";

function row(id: string, category: string) {
  return {
    id,
    category,
    content: `memory ${id}`,
    created_at: "2026-12-12T00:00:00Z",
    provenance: {},
  };
}

describe("profile", () => {
  it("groups entries by category, newest first as returned", async () => {
    const db = new FakeDb(() => [row("m1", "fact"), row("m2", "howto")]);
    const result = await profile({ db }, { entity: " Arjun " });
    expect(result.entries.map((e) => e.id)).toEqual(["m1", "m2"]);
    expect(result.truncated).toBe(false);
    expect(db.calls[0].params).toEqual(["arjun", 201]);
  });

  it("reports truncation when more than 200 active entries exist", async () => {
    const rows = Array.from({ length: 201 }, (_, i) => row(`m${i}`, "fact"));
    const db = new FakeDb(() => rows);
    const result = await profile({ db }, { entity: "arjun" });
    expect(result.entries).toHaveLength(200);
    expect(result.truncated).toBe(true);
  });

  it("only reads active entries and can filter by category", async () => {
    const db = new FakeDb(() => []);
    await profile({ db }, { entity: "arjun", category: "lesson" });
    const sql = db.calls[0].sql;
    expect(sql).toContain("m.status = 'active'");
    expect(sql).toContain("m.category = $3");
    expect(db.calls[0].params).toEqual(["arjun", 201, "lesson"]);
  });

  it("hides restricted entities from members when gated", async () => {
    const db = new FakeDb(() => []);
    await profile({ db }, { entity: "ceo", scope: { gated: true, callerEntity: "dev-1", isAdmin: false } });
    expect(db.calls[0].sql).toContain("e.visibility = 'public' OR e.name = $3 OR $4::boolean");
    expect(db.calls[0].params).toEqual(["ceo", 201, "dev-1", false]);
  });

  it("shifts visibility params after an optional category filter", async () => {
    const db = new FakeDb(() => []);
    await profile({ db }, { entity: "ceo", category: "fact", scope: { gated: true, callerEntity: "dev-1", isAdmin: true } });
    expect(db.calls[0].sql).toContain("m.category = $3");
    expect(db.calls[0].sql).toContain("e.name = $4 OR $5::boolean");
    expect(db.calls[0].params).toEqual(["ceo", 201, "fact", "dev-1", true]);
  });

  it("adds no predicate when gating is off", async () => {
    const db = new FakeDb(() => []);
    await profile({ db }, { entity: "ceo", scope: { gated: false, callerEntity: "dev-1", isAdmin: false } });
    expect(db.calls[0].sql).not.toContain("visibility");
    expect(db.calls[0].params).toEqual(["ceo", 201]);
  });
});
