import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli as runExportCli } from "../scripts/export";
import { runCli as runImportCli } from "../scripts/import";
import type { KoshaConfig } from "../src/config";
import { FakeDb } from "./fakes";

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

const row = {
  id: "11111111-1111-4111-8111-111111111111",
  entity: "arjun",
  category: "fact",
  content: "Accounting closes on the 5th.",
  status: "active",
  superseded_by: null,
  provenance: { machine: "omarchy" },
  created_at: "2026-12-20T00:00:00Z",
  content_hash: "abc123",
};

describe("export CLI", () => {
  it("requires --entity and writes jsonl to --out", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kosha-export-"));
    const out = join(dir, "e.jsonl");
    const logged: string[] = [];
    const db = new FakeDb(() => [row]);
    const code = await runExportCli(["--entity", "arjun", "--format", "jsonl", "--out", out], {
      db,
      log: (line) => logged.push(line),
    });
    expect(code).toBe(0);
    expect(logged[0]).toContain("exported 1 memories");
    expect(readFileSync(out, "utf8")).toContain(JSON.stringify(row));
  });

  it("rejects a missing --entity", async () => {
    const logged: string[] = [];
    const code = await runExportCli([], { db: new FakeDb(), log: (line) => logged.push(line) });
    expect(code).toBe(1);
    expect(logged[0]).toContain("--entity is required");
  });
});

describe("import CLI", () => {
  it("requires --file and reports the import result", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kosha-import-"));
    const file = join(dir, "in.jsonl");
    writeFileSync(file, `${JSON.stringify(row)}\n`);
    const db = new FakeDb((sql) => {
      // plan deviation: resolveEntity needs the entity stub (as in the lib test's dbWith)
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("content_hash = $3")) return [{ id: "existing" }];
      return [];
    });
    const logged: string[] = [];
    const code = await runImportCli(["--file", file], { db, cfg, log: (line) => logged.push(line) });
    expect(code).toBe(0);
    expect(logged[0]).toBe("imported=0 duplicates=1");
  });

  it("rejects a missing --file", async () => {
    const logged: string[] = [];
    const code = await runImportCli([], { db: new FakeDb(), cfg, log: (line) => logged.push(line) });
    expect(code).toBe(1);
    expect(logged[0]).toContain("--file is required");
  });
});