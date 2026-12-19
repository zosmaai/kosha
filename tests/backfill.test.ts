import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBackfill, type BackfillOptions } from "../scripts/backfill";
import { FakeDb } from "./fakes";
import type { KoshaConfig } from "../src/config";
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

function sessionFile(name: string, body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "brain-sess-"));
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
}

const goodSession = [
  JSON.stringify({ type: "session", id: "sess-1", cwd: "/work", timestamp: "t" }),
  JSON.stringify({ type: "message", message: { role: "user", content: "how do we close books?" } }),
].join("\n");

const keepAll: Validator = async (items: ValidateItem[]) =>
  items.map((): ValidateResult => ({ keep: true, category: "fact", probability: 0.9 }));

function deps(distilled: { category: "fact" | "lesson" | "howto"; content: string }[], overrides: Partial<{ db: FakeDb }> = {}) {
  const db =
    overrides.db ??
    new FakeDb((sql) => {
      if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m1" }];
      return [];
    });
  return {
    db,
    cfg,
    embed: async () => [0.1, 0.2, 0.3],
    judge: async () => ({ action: "insert" as const }),
    distill: async () => distilled,
  };
}

describe("runBackfill", () => {
  it("stores nothing and fails the file when no validator is configured", async () => {
    const f = sessionFile("s1.jsonl", goodSession);
    const { db } = deps([{ category: "fact", content: "a" }]);
    const summary = await runBackfill({ ...deps([{ category: "fact", content: "a" }]), db }, { files: [f], entity: "arjun", dryRun: false, machine: "omarchy" });
    expect(summary).toEqual({ inserted: 0, superseded: 0, duplicates: 0, rejected: 0, failed: 1, skipped: 0 });
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("writes distilled memories with session provenance", async () => {
    const f = sessionFile("s1.jsonl", goodSession);
    const { db } = deps([{ category: "fact", content: "books close on the 5th" }]);
    const d = { ...deps([{ category: "fact", content: "books close on the 5th" }]), db, validate: keepAll };
    const summary = await runBackfill(d, { files: [f], entity: "arjun", dryRun: false, machine: "omarchy" });
    expect(summary.inserted).toBe(1);
    const insert = db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
    const provenance = JSON.parse(String(insert?.params?.[4]));
    expect(provenance.session_id).toBe("sess-1");
    expect(provenance.machine).toBe("omarchy");
    expect(provenance.cwd).toBe("/work");
    expect(provenance.validation).toBe("run");
  });

  it("stamps validation run when the chunk was validated", async () => {
    const d = {
      ...deps([{ category: "fact", content: "a" }]),
      validate: async (items: { category: string; content: string }[]) =>
        items.map(() => ({ keep: true, category: "fact" as const, probability: 0.9 })),
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary.inserted).toBe(1);
    const insert = d.db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
    expect(JSON.parse(String(insert?.params?.[4])).validation).toBe("run");
  });

  it("writes nothing on a dry run but still reports candidates", async () => {
    const d = deps([{ category: "fact", content: "a" }, { category: "fact", content: "b" }]);
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: true,
      machine: "omarchy",
    });
    expect(summary.inserted).toBe(2);
    expect(d.db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("counts duplicates and supersessions separately", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("ORDER BY embedding")) return [{ id: "old", content: "old", category: "fact" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m9" }];
      return [];
    });
    let call = 0;
    const d = {
      ...deps([{ category: "fact", content: "a" }, { category: "fact", content: "b" }], { db }),
      validate: keepAll,
      judge: async () =>
        (call++ === 0 ? { action: "duplicate" as const, id: "old" } : { action: "supersede" as const, ids: ["old"] }),
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary).toEqual({ inserted: 0, superseded: 1, duplicates: 1, rejected: 0, failed: 0, skipped: 0 });
  });

  it("skips a failed session and rethrows nothing", async () => {
    const d = {
      ...deps([]),
      distill: async () => {
        throw new Error("llm down");
      },
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("bad.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary.failed).toBe(1);
    expect(summary.inserted).toBe(0);
  });

  it("counts an empty session as neither failed nor inserted", async () => {
    const d = deps([]);
    const summary = await runBackfill(d, {
      files: [sessionFile("empty.jsonl", "")],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary).toEqual({ inserted: 0, superseded: 0, duplicates: 0, rejected: 0, failed: 0, skipped: 0 });
  });

  it("chunk-validates candidates in batches of ten", async () => {
    const candidates = Array.from({ length: 11 }, (_, i) => ({ category: "fact" as const, content: `c${i}` }));
    const sizes: number[] = [];
    const d = {
      ...deps(candidates),
      validate: async (items: { category: string; content: string }[]) => {
        sizes.push(items.length);
        return items.map(() => ({ keep: true, category: "fact" as const, probability: 0.9 }));
      },
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(sizes).toEqual([10, 1]);
    expect(summary.inserted).toBe(11);
  });

  it("counts rejected candidates and logs them", async () => {
    const lines: string[] = [];
    const d = {
      ...deps([{ category: "fact", content: "transient" }]),
      log: (line: string) => lines.push(line),
      validate: async () => [{ keep: false, category: "fact" as const, probability: 0.2 }],
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary).toEqual({ inserted: 0, superseded: 0, duplicates: 0, rejected: 1, failed: 0, skipped: 0 });
    expect(lines.some((l) => l.includes("rejected") && l.includes("0.20"))).toBe(true);
  });

  it("fails the chunk when validation throws", async () => {
    const lines: string[] = [];
    const d = {
      ...deps([{ category: "fact", content: "a" }]),
      log: (l: string) => lines.push(l),
      validate: async () => Promise.reject(new Error("llm down")),
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary).toEqual({ inserted: 0, superseded: 0, duplicates: 0, rejected: 0, failed: 1, skipped: 0 });
    // A file whose chunk failed must not also print "ok <file>" (review 9).
    expect(lines.some((l) => l.startsWith("ok"))).toBe(false);
  });

  it("dry-run validates and logs rejects without inserting", async () => {
    const lines: string[] = [];
    const d = {
      ...deps([{ category: "fact", content: "keep me" }, { category: "fact", content: "drop me" }]),
      log: (line: string) => lines.push(line),
      validate: async (items: { category: string; content: string }[]) => [
        { keep: true, category: "howto" as const, probability: 0.9 },
        { keep: false, category: "fact" as const, probability: 0.1 },
      ],
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: true,
      machine: "omarchy",
    });
    expect(summary.inserted).toBe(1);
    expect(summary.rejected).toBe(1);
    expect(lines.some((l) => l.includes("[dry-run] howto: keep me"))).toBe(true);
    expect(lines.some((l) => l.includes("rejected") && l.includes("drop me"))).toBe(true);
    expect(d.db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("dry-run reports a validator outage instead of hiding it", async () => {
    const lines: string[] = [];
    const d = {
      ...deps([{ category: "fact", content: "a" }]),
      log: (l: string) => lines.push(l),
      validate: async () => Promise.reject(new Error("llm down")),
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: true,
      machine: "omarchy",
    });
    expect(summary.failed).toBe(1);
    expect(lines.some((l) => l.startsWith("ok"))).toBe(false);
  });

  it("attempts edge linking when packet tracking failed", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m1" }];
      if (sql.includes("INSERT INTO backfilled_files")) throw new Error("tracking down");
      return [];
    });
    const d = {
      ...deps([{ category: "fact", content: "a" }, { category: "fact", content: "b" }], { db }),
      validate: keepAll,
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary.inserted).toBe(2);
    expect(db.calls.some((c) => c.sql.includes("SELECT id, embedding"))).toBe(true);
  });

  it("skips files whose hash is already recorded", async () => {
    const lines: string[] = [];
    let distilled = 0;
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
      if (sql.includes("FROM backfilled_files")) return [{ "?column?": 1 }];
      return [];
    });
    const d = {
      ...deps([], { db }),
      distill: async () => {
        distilled += 1;
        return [];
      },
      log: (line: string) => lines.push(line),
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary.skipped).toBe(1);
    expect(distilled).toBe(0);
    expect(lines.some((l) => l.includes("already processed"))).toBe(true);
  });

  it("records what each file yielded", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m1" }];
      return [];
    });
    const d = { ...deps([{ category: "fact", content: "a" }], { db }), validate: keepAll };
    await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    const rec = db.calls.find((c) => c.sql.includes("INSERT INTO backfilled_files"));
    expect(rec).toBeDefined();
    const sha = createHash("sha256").update(goodSession).digest("hex");
    expect(rec!.params![1]).toBe(sha);
    expect(rec!.params![3]).toBe("sess-1");
    expect(rec!.params![4]).toBe(1); // inserted
    expect(rec!.params![8]).toBe(false); // failed
  });

  it("records failed files as failed so they stay reprocessable", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
      if (sql.includes("FROM backfilled_files")) expect(sql).toContain("NOT failed");
      return [];
    });
    const d = {
      ...deps([], { db }),
      distill: async () => {
        throw new Error("llm down");
      },
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("bad.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary.failed).toBe(1);
    const rec = db.calls.find((c) => c.sql.includes("INSERT INTO backfilled_files"));
    expect(rec!.params![8]).toBe(true);
  });

  it("dry run records nothing", async () => {
    const db = new FakeDb(() => []);
    const d = deps([{ category: "fact", content: "a" }], { db });
    await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: true,
      machine: "omarchy",
    });
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO backfilled_files"))).toBe(false);
  });

  it("parses claude-format files when format=claude", async () => {
    const claudeFile = sessionFile(
      "s1.jsonl",
      JSON.stringify({ type: "user", message: { role: "user", content: "how do we close books?" } }),
    );
    const d = { ...deps([{ category: "howto", content: "Close books on the 5th." }]), validate: keepAll };
    const summary = await runBackfill(d, {
      files: [claudeFile],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
      format: "claude",
    });
    expect(summary.inserted).toBe(1);
  });

  it("parses opencode-format files when format=opencode", async () => {
    const ocFile = sessionFile(
      "s1.jsonl",
      JSON.stringify({ role: "user", text: "how do we close books?", ts: 1 }),
    );
    const d = { ...deps([{ category: "howto", content: "Close books on the 5th." }]), validate: keepAll };
    const summary = await runBackfill(d, {
      files: [ocFile],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
      format: "opencode",
    });
    expect(summary.inserted).toBe(1);
  });

  it("cleanup never deletes staged files under dry-run", async () => {
    const withText = sessionFile("s1.jsonl", goodSession);
    const empty = sessionFile("empty.jsonl", "");
    const d = deps([{ category: "fact", content: "a" }]);
    const summary = await runBackfill(d, {
      files: [withText, empty],
      entity: "arjun",
      dryRun: true,
      machine: "omarchy",
      cleanup: true,
    });
    expect(summary.inserted).toBe(1);
    expect(existsSync(withText)).toBe(true);
    expect(existsSync(empty)).toBe(true);
  });

  it("cleanup keeps files whose tracking insert failed", async () => {
    const f = sessionFile("s1.jsonl", goodSession);
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m1" }];
      if (sql.includes("INSERT INTO backfilled_files")) throw new Error("db down");
      return [];
    });
    const d = { ...deps([{ category: "fact", content: "a" }], { db }), validate: keepAll };
    const summary = await runBackfill(d, {
      files: [f],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
      cleanup: true,
    });
    expect(summary.inserted).toBe(1);
    expect(existsSync(f)).toBe(true); // tracking failed → keep for retry
  });

  it("rejects an unknown --format and leaves the file untouched", async () => {
    const f = sessionFile("s1.jsonl", goodSession);
    const d = deps([{ category: "fact", content: "a" }]);
    await expect(
      runBackfill(d, {
        files: [f],
        entity: "arjun",
        dryRun: false,
        machine: "omarchy",
        format: "bogus" as unknown as BackfillOptions["format"],
        cleanup: true,
      }),
    ).rejects.toThrow(/unknown --format/);
    expect(existsSync(f)).toBe(true);
  });

  it("cleanup unlinks processed files and keeps failed ones", async () => {
    const ok = sessionFile("ok.jsonl", goodSession);
    const bad = sessionFile("bad.jsonl", goodSession);
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m1" }];
      if (sql.includes("INSERT INTO backfilled_files")) return [{ id: "p1" }];
      return [];
    });
    let n = 0;
    const d = {
      ...deps([{ category: "fact" as const, content: "a" }], { db }),
      validate: keepAll,
      distill: async () => {
        n += 1;
        if (n === 2) throw new Error("llm down");
        return [{ category: "fact" as const, content: "a" }];
      },
    };
    await runBackfill(d, { files: [ok, bad], entity: "arjun", dryRun: false, machine: "omarchy", cleanup: true });
    expect(existsSync(ok)).toBe(false);
    expect(existsSync(bad)).toBe(true);
  });
  it("keeps unvalidated files for retry even with cleanup", async () => {
    const f = sessionFile("s1.jsonl", goodSession);
    const d = {
      ...deps([{ category: "fact", content: "a" }]),
      validate: async () => {
        throw new Error("llm down");
      },
      log: () => {},
    };
    const summary = await runBackfill(d, { files: [f], entity: "arjun", dryRun: false, machine: "omarchy", cleanup: true });
    expect(summary.failed).toBe(1);
    expect(summary.inserted).toBe(0);
    expect(existsSync(f)).toBe(true);
  });

  it("links stored insights to the packet and to each other", async () => {
    let memoryCalls = 0;
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: memoryCalls++ === 0 ? "m1" : "m2" }];
      if (sql.includes("INSERT INTO backfilled_files")) return [{ id: "p1" }];
      if (sql.includes("SELECT id, embedding"))
        return [
          { id: "m1", embedding: "[1,0]" },
          { id: "m2", embedding: "[0.9,0.1]" },
        ];
      return [];
    });
    const d = {
      ...deps([{ category: "fact", content: "a" }, { category: "fact", content: "b" }], { db }),
      validate: keepAll,
    };
    const summary = await runBackfill(d, { files: [sessionFile("s1.jsonl", goodSession)], entity: "arjun", dryRun: false, machine: "omarchy" });
    expect(summary.inserted).toBe(2);
    const edgeCalls = db.calls.filter((c) => c.sql.includes("INSERT INTO memory_edges"));
    const derives = edgeCalls.filter((c) => c.params?.[2] === "derives-from");
    const related = edgeCalls.filter((c) => c.params?.[2] === "related");
    expect(derives.map((c) => c.params)).toEqual([
      ["m1", "p1", "derives-from"],
      ["m2", "p1", "derives-from"],
    ]);
    expect(related.map((c) => c.params)).toEqual([["m1", "m2", "related"]]);
  });
});

describe("inferFormat", () => {
  it("routes staging <harness> label dirs to the right parser", async () => {
    const { inferFormat } = await import("../scripts/backfill");
    expect(inferFormat("/s/shanvit/pi/2026.jsonl", "shanvit")).toBe("pi");
    expect(inferFormat("/s/shanvit/claude/2026.jsonl", "shanvit")).toBe("claude");
    expect(inferFormat("/s/shanvit/opencode/2026.jsonl", "shanvit")).toBe("opencode");
    expect(inferFormat("/s/shanvit/--home-x/2026.jsonl", "shanvit")).toBe("pi");
  });
});
