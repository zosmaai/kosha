import { describe, expect, it } from "vitest";
import { normalizeName, resolveEntity } from "../src/entities.js";
import { FakeDb } from "./fakes.js";

describe("normalizeName", () => {
  it("trims, lowercases and collapses whitespace", () => {
    expect(normalizeName("  Arjun   Kumar ")).toBe("arjun kumar");
  });
});

describe("resolveEntity", () => {
  it("upserts and returns the entity id, defaulting to human", async () => {
    const db = new FakeDb(() => [{ id: "e1" }]);
    const id = await resolveEntity(db, "  Arjun ", ["pm-agent"]);
    expect(id).toBe("e1");
    expect(db.calls[0].sql).toContain("ON CONFLICT (name)");
    expect(db.calls[0].params).toEqual(["human", "arjun"]);
  });

  it("marks configured agent names as agents", async () => {
    const db = new FakeDb(() => [{ id: "e2" }]);
    await resolveEntity(db, "PM-Agent", ["pm-agent"]);
    expect(db.calls[0].params).toEqual(["agent", "pm-agent"]);
  });

  it("honours an explicit kind override", async () => {
    const db = new FakeDb(() => [{ id: "e3" }]);
    await resolveEntity(db, "pm-agent", ["pm-agent"], "human");
    expect(db.calls[0].params).toEqual(["human", "pm-agent"]);
  });

  it("rejects an empty name", async () => {
    const db = new FakeDb();
    await expect(resolveEntity(db, "   ", [])).rejects.toThrow(/empty/);
  });
});
