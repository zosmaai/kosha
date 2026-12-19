import { describe, expect, it } from "vitest";
import { runSource, tick } from "../scripts/worker";
import { FakeDb } from "./fakes";
import type { KoshaConfig } from "../src/config";
import type { Adapter, AdapterDeps, CollectResult, SourceItem } from "../src/adapters";
import type { SourceRow } from "../src/sources";
import type { ValidateItem, ValidateResult, Validator } from "../src/validator";

const cfg: KoshaConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  self: "arjun",
  agentNames: [],
  allowedDomains: [],
  recallMinScore: 2,
  recallFusionWeights: [1, 1],
};

const row = { id: "s1", adapter: "fake", entity: "someone", config: {}, secret: null, enabled: true, schedule: { mode: "on-change" as const }, cursor: {}, last_run_at: null, last_error: null } satisfies SourceRow;

const keepAll: Validator = async (items: ValidateItem[]) =>
  items.map((): ValidateResult => ({ keep: true, category: "fact", probability: 0.9 }));

function deps(items: SourceItem[], overrides: Partial<{ db: FakeDb; distillError: boolean }> = {}) {
  const db =
    overrides.db ??
    new FakeDb((sql) => {
      if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("FROM backfilled_files")) return [];
      if (sql.includes("INSERT INTO backfilled_files")) return [{ id: "p1" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m1" }];
      return [];
    });
  return {
    db,
    cfg,
    embed: async () => [0.1, 0.2, 0.3],
    judge: async () => ({ action: "insert" as const }),
    distill: overrides.distillError
      ? async () => {
          throw new Error("distill outage");
        }
      : async () => [{ category: "fact" as const, content: "a durable fact" }],
    validate: keepAll,
    log: () => {},
  };
}

const adapterFor = (result: CollectResult | (() => Promise<CollectResult>), type = "fake"): Adapter => ({
  type,
  parseConfig: () => ({}),
  collect: async (): Promise<CollectResult> => (typeof result === "function" ? await result() : result),
});

describe("runSource", () => {
  it("captures items through the gated path, records packets + edges, advances the cursor", async () => {
    const d = deps([{ text: "a durable fact", ref: "ref-1" }]);
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "a durable fact", ref: "ref-1" }], cursor: { seen: 1 } }) });
    expect(summary).toMatchObject({ stored: 1, duplicates: 0, rejected: 0, unvalidated: 0, failed: 0 });
    const sqls = d.db.calls.map((c) => c.sql);
    expect(sqls.some((s) => s.includes("INSERT INTO backfilled_files"))).toBe(true);
    expect(sqls.some((s) => s.includes("INSERT INTO memory_edges"))).toBe(true);
    const cursorCall = d.db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(cursorCall.sql).toContain("cursor = $1");
    expect(cursorCall.params).toContain(JSON.stringify({ seen: 1 }));
  });

  it("skips items whose packet sha is already processed (not failed)", async () => {
    let distilled = 0;
    const d = deps([], {
      db: new FakeDb((sql) => {
        if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
        if (sql.includes("FROM backfilled_files")) return [{ "?column?": 1 }];
        return [];
      }),
    });
    d.distill = async () => {
      distilled++;
      return [{ category: "fact" as const, content: "x" }];
    };
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "seen before", ref: "ref-1" }], cursor: {} }) });
    expect(summary.skipped).toBe(1);
    expect(distilled).toBe(0);
    expect(d.db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("a failed item holds the cursor for retry and records last_error", async () => {
    const d = deps([], { distillError: true });
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "boom item", ref: "ref-1" }], cursor: { seen: 1 } }) });
    expect(summary.failed).toBe(1);
    const runCall = d.db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(runCall.sql).not.toContain("cursor =");
    expect(runCall.params![0]).toContain("retry");
  });

  it("an adapter section failure (failed>0) still persists the merged cursor", async () => {
    const d = deps([], {});
    const summary = await runSource(d, row, {
      fake: adapterFor({ items: [{ text: "a durable fact", ref: "ref-1" }], cursor: { gmail: { "a@b.c": 1 }, chat: { "spaces/A": "2024-01-01T00:00:00Z" } }, failed: 1, skipped: 0 }),
    });
    expect(summary.failed).toBe(1);
    const updateCall = d.db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(updateCall.sql).toContain("cursor = $");
    expect(updateCall.params![0]).toBe(JSON.stringify({ gmail: { "a@b.c": 1 }, chat: { "spaces/A": "2024-01-01T00:00:00Z" } }));
    expect(updateCall.params![1]).toContain("adapter section failure");
  });

  it("an item-level ingest failure holds the merged cursor for retry", async () => {
    const d = deps([], {});
    d.embed = async () => {
      throw new Error("embed down");
    };
    const summary = await runSource(d, row, {
      fake: adapterFor({ items: [{ text: "a durable fact", ref: "ref-1" }], cursor: { seen: 2 }, failed: 0 }),
    });
    expect(summary.failed).toBe(1);
    const updateCall = d.db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(updateCall.sql).not.toContain("cursor =");
    expect(updateCall.params![0]).toContain("cursor held for retry");
  });

  it("records validator rejects on the packet like backfill does", async () => {
    const d = deps([], {});
    d.validate = async (items) => items.map((): ValidateResult => ({ keep: false, category: "fact", probability: 0.2 }));
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "candidate", ref: "ref-1" }], cursor: {} }) });
    expect(summary.rejected).toBe(1);
    const packet = d.db.calls.find((c) => c.sql.includes("INSERT INTO backfilled_files"))!;
    expect(packet.params![7]).toBe(1); // rejected column includes outcome.rejected
  });

  it("resolves a per-item entity override", async () => {
    const d = deps([]);
    await runSource(d, row, { fake: adapterFor({ items: [{ text: "t", ref: "r", entity: "someone-else" }], cursor: {} }) });
    const entityInsert = d.db.calls.find((c) => c.sql.includes("INSERT INTO entities"))!;
    expect(JSON.stringify(entityInsert.params)).toContain("someone-else");
  });

  it("an unresolvable per-item entity is a failed item that holds the cursor", async () => {
    const d = deps([], { db: new FakeDb(() => []) });
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "t", ref: "r", entity: "ghost" }], cursor: {} }) });
    expect(summary.failed).toBe(1);
    expect(summary.skipped).toBe(0);
    const runCall = d.db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(runCall.sql).not.toContain("cursor =");
  });

  it("a validator outage stores nothing, records a failed packet, and holds the cursor", async () => {
    const d = deps([], {
      db: new FakeDb((sql) => {
        if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
        if (sql.includes("INSERT INTO backfilled_files")) return [{ id: "p1" }];
        return [];
      }),
    });
    d.validate = async () => {
      throw new Error("validator down");
    };
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "t", ref: "r" }], cursor: { seen: 1 } }) });
    expect(summary).toMatchObject({ stored: 0, failed: 1, unvalidated: 1 });
    expect(d.db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
    expect(d.db.calls.some((c) => c.sql.includes("INSERT INTO memory_edges"))).toBe(false);
    const packet = d.db.calls.find((c) => c.sql.includes("INSERT INTO backfilled_files"))!;
    expect(packet.params).toContain(true);
    const runCall = d.db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(runCall.sql).not.toContain("cursor =");
  });

  it("uses the adapter-supplied sha when present (sessions dedupe parity with backfill)", async () => {
    const sha = "a".repeat(64);
    const d = deps([], {
      db: new FakeDb((sql) => {
        if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
        if (sql.includes("FROM backfilled_files")) return [{ "?column?": 1 }];
        return [];
      }),
    });
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "x", ref: "staging:s1.jsonl", sha }], cursor: {} }) });
    expect(summary.skipped).toBe(1);
    expect(d.db.calls.find((c) => c.sql.includes("FROM backfilled_files"))!.params).toContain(sha);
  });

  it("tick isolates source failures: one bad collect does not stop the others", async () => {
    const good = adapterFor({ items: [], cursor: {} });
    const d = deps([], {
      db: new FakeDb((sql) => {
        if (sql.includes("FROM sources")) {
          return [
            { ...row, id: "bad", adapter: "bad" },
            { ...row, id: "good" },
          ];
        }
        if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
        return [];
      }),
    });
    await tick(d, { fake: good, bad: { type: "bad", parseConfig: () => ({}), collect: async () => { throw new Error("api down"); } } });
    const updates = d.db.calls.filter((c) => c.sql.includes("UPDATE sources"));
    expect(updates.some((c) => JSON.stringify(c.params).includes("api down"))).toBe(true);
  });

  it("tick skips cron sources whose window does not match; on-change runs every tick", async () => {
    const now = new Date(2026, 11, 14, 9, 0); // Mon 09:00 local
    const runs: string[] = [];
    const fake: Adapter = {
      type: "fake",
      parseConfig: () => ({}),
      collect: async (r: SourceRow) => {
        runs.push(r.id);
        return { items: [], cursor: {} };
      },
    };
    const d = deps([], {
      db: new FakeDb((sql) => {
        if (sql.includes("FROM sources")) {
          return [
            { ...row, id: "hit", schedule: { mode: "cron", cron: "0 9 * * *" }, last_run_at: new Date(2026, 11, 14, 8, 58).toISOString() },
            { ...row, id: "miss", schedule: { mode: "cron", cron: "0 10 * * *" }, last_run_at: new Date(2026, 11, 14, 8, 58).toISOString() },
            { ...row, id: "always", last_run_at: now.toISOString() },
          ];
        }
        return [];
      }),
    });
    await tick(d, { fake }, now);
    expect(runs).toEqual(["hit", "always"]);
  });

  it("tick survives a transient listSources failure (logs, does not crash)", async () => {
    const d = deps([]);
    const boom = new FakeDb(() => {
      throw new Error("connection blip");
    });
    await expect(tick({ ...d, db: boom }, {})).resolves.toBeUndefined();
  });
});