import { describe, expect, it } from "vitest";
import { profile } from "../src/profile.js";
import { FakeDb } from "./fakes.js";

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
});
