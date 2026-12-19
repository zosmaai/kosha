import { describe, expect, it } from "vitest";
import { entityExists, findSourceByPrefix, getSource, insertSource, listSources, setSourceRunState, updateSource } from "../src/sources";
import { FakeDb } from "./fakes";

const row = {
  id: "s1",
  adapter: "google",
  entity: "someone",
  config: { mailboxes: [] },
  secret: null,
  enabled: true,
  schedule: { mode: "on-change" },
  cursor: {},
  last_run_at: null,
  last_error: null,
};

describe("sources accessors", () => {
  it("listSources selects all rows, or only enabled when asked", async () => {
    const db = new FakeDb(() => [row]);
    expect(await listSources(db)).toHaveLength(1);
    expect(await listSources(db, true)).toHaveLength(1);
    expect(db.calls[0].sql).toContain("FROM sources");
    expect(db.calls[0].sql).not.toContain("WHERE enabled");
    expect(db.calls[1].sql).toContain("WHERE enabled");
  });

  it("insertSource stringifies config and defaults secret/enabled", async () => {
    const db = new FakeDb(() => [row]);
    await insertSource(db, { adapter: "google", entity: "someone", config: { mailboxes: [{ email: "a@b.c" }] } });
    const call = db.calls[0];
    expect(call.sql).toContain("INSERT INTO sources");
    expect(call.params).toEqual([
      "google",
      "someone",
      JSON.stringify({ mailboxes: [{ email: "a@b.c" }] }),
      null,
      false,
      JSON.stringify({ mode: "on-change" }),
    ]);
  });

  it("insertSource carries a schedule; updateSource patches it", async () => {
    const db = new FakeDb(() => [row]);
    await insertSource(db, { adapter: "google", entity: "someone", config: {}, schedule: { mode: "cron", cron: "0 9 * * 1-5" } });
    expect(db.calls[0].params).toContain(JSON.stringify({ mode: "cron", cron: "0 9 * * 1-5" }));
    const db2 = new FakeDb(() => [row]);
    await updateSource(db2, "s1", { schedule: { mode: "on-change" } });
    expect(db2.calls[0].sql).toContain("schedule = $1");
    expect(db2.calls[0].params).toContain(JSON.stringify({ mode: "on-change" }));
  });

  it("listSources defaults a missing schedule", async () => {
    const db = new FakeDb(() => [{ ...row, schedule: null }]);
    expect((await listSources(db))[0].schedule).toEqual({ mode: "on-change" });
  });

  it("updateSource builds SET clauses only for provided fields", async () => {
    const db = new FakeDb(() => [row]);
    await updateSource(db, "s1", { enabled: false });
    const call = db.calls[0];
    expect(call.sql).toContain("enabled = $1");
    expect(call.sql).toContain("updated_at = now()");
    expect(call.params).toEqual([false, "s1"]);
  });

  it("setSourceRunState advances cursor only when provided, stamps last_run_at, records error", async () => {
    const db = new FakeDb();
    await setSourceRunState(db, "s1", { cursor: { gmail: { "a@b.c": 100 } }, error: null });
    expect(db.calls[0].sql).toContain("cursor = $1");
    expect(db.calls[0].sql).toContain("last_run_at = now()");
    expect(db.calls[0].params).toEqual([JSON.stringify({ gmail: { "a@b.c": 100 } }), null, "s1"]);
    const db2 = new FakeDb();
    await setSourceRunState(db2, "s1", { error: "boom" });
    expect(db2.calls[0].sql).not.toContain("cursor =");
    expect(db2.calls[0].params).toEqual(["boom", "s1"]);
  });

  it("findSourceByPrefix uses a LIKE prefix; getSource is exact", async () => {
    const db = new FakeDb(() => [row]);
    await findSourceByPrefix(db, "s1");
    expect(db.calls[0].sql).toContain("LIKE lower($1)");
    expect(db.calls[0].params).toEqual(["s1%"]);
    // Wildcards in the prefix are escaped, not interpreted.
    await findSourceByPrefix(db, "50%_x");
    expect(db.calls[1].params).toEqual(["50\\%\\_x%"]);
    await getSource(db, "s1");
    expect(db.calls[2].sql).toContain("WHERE id = $1");
  });

  it("entityExists checks the entities table by normalized name", async () => {
    const db = new FakeDb((sql) => (sql.includes("FROM entities") ? [{ "?column?": 1 }] : []));
    expect(await entityExists(db, "someone")).toBe(true);
    expect(await entityExists(new FakeDb(), "ghost")).toBe(false);
  });
});