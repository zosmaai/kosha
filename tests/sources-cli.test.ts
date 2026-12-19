import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../scripts/sources";
import { FakeDb } from "./fakes";
import type { KoshaConfig } from "../src/config";
import type { SourceRow } from "../src/sources";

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

const row = { id: "aaaa1111-0000-0000-0000-000000000000", adapter: "google", entity: "someone", config: {}, secret: null, enabled: false, schedule: { mode: "on-change" as const }, cursor: {}, last_run_at: null, last_error: null } satisfies SourceRow;

function cliDb(handler: (sql: string, params?: unknown[]) => unknown[] = () => []): FakeDb {
  return new FakeDb((sql, params) => {
    if (sql.includes("FROM entities")) return [{ id: "e1" }];
    return handler(sql, params);
  });
}

describe("sources CLI", () => {
  it("add validates adapter, entity, config and stores the key when asked", async () => {
    process.env.KOSHA_SECRETS_KEY = "ab".repeat(32);
    const dir = mkdtempSync(join(tmpdir(), "kosha-cli-"));
    const keyPath = join(dir, "sa.json");
    writeFileSync(keyPath, JSON.stringify({ client_email: "bot@corp.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----" }));
    const logged: string[] = [];
    const db = cliDb((sql) => {
      if (sql.includes("INSERT INTO sources")) return [row];
      if (sql.includes("INSERT INTO secrets")) return [];
      return [];
    });
    const code = await runCli(
      ["add", "--adapter", "google", "--entity", "Someone", "--key-file", keyPath, "--config", '{"mailboxes":[{"email":"a@b.c"}]}'],
      { db, cfg, log: (l) => logged.push(l) },
    );
    expect(code).toBe(0);
    const sourceInsert = db.calls.find((c) => c.sql.includes("INSERT INTO sources"))!;
    expect(sourceInsert.params).toContain("google");
    expect(sourceInsert.params).toContain("someone");
    const secretInsert = db.calls.find((c) => c.sql.includes("INSERT INTO secrets"))!;
    expect(JSON.stringify(secretInsert.params)).not.toContain("BEGIN PRIVATE KEY");
    expect(logged.join("\n")).toContain(row.id);
    delete process.env.KOSHA_SECRETS_KEY;
  });

  it("rejects an unknown adapter and a missing entity loudly", async () => {
    const logged: string[] = [];
    const code = await runCli(["add", "--adapter", "nope", "--entity", "someone"], { db: cliDb(), cfg, log: (l) => logged.push(l) });
    expect(code).toBe(1);
    expect(logged.join("\n")).toContain("unknown adapter");
    const db2 = new FakeDb(() => []); // entities lookup returns nothing
    const code2 = await runCli(["add", "--adapter", "google", "--entity", "ghost"], { db: db2, cfg, log: (l) => logged.push(l) });
    expect(code2).toBe(1);
    expect(logged.join("\n")).toContain("does not exist");
  });

  it("add validates per-mailbox entity overrides against the entities table", async () => {
    const logged: string[] = [];
    const db = new FakeDb((sql, params) => {
      if (sql.includes("FROM entities")) return params?.[0] === "someone" ? [{ id: "e1" }] : [];
      if (sql.includes("INSERT INTO sources")) return [row];
      return [];
    });
    const code = await runCli(
      ["add", "--adapter", "google", "--entity", "someone", "--config", '{"mailboxes":[{"email":"a@b.c","entity":"ghost"}]}'],
      { db, cfg, log: (l) => logged.push(l) },
    );
    expect(code).toBe(1);
    expect(logged.join("\n")).toContain('entity "ghost" does not exist');
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO sources"))).toBe(false);
  });

  it("enable/disable resolve an id prefix uniquely", async () => {
    const logged: string[] = [];
    const db = new FakeDb((sql) => (sql.includes("LIKE") ? [row] : [row]));
    expect(await runCli(["enable", "aaaa"], { db, cfg, log: (l) => logged.push(l) })).toBe(0);
    const update = db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(update.params).toContain(true);
    const ambiguous = new FakeDb((sql) => (sql.includes("LIKE") ? [row, { ...row, id: "aaaa2222-0000-0000-0000-000000000000" }] : []));
    expect(await runCli(["disable", "aaaa"], { db: ambiguous, cfg, log: (l) => logged.push(l) })).toBe(1);
    expect(logged.join("\n")).toContain("ambiguous");
  });

  it("store-key encrypts into D0 and refuses without the master key", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kosha-cli-"));
    const keyPath = join(dir, "sa.json");
    writeFileSync(keyPath, JSON.stringify({ client_email: "bot@corp.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----" }));
    const db = new FakeDb((sql) => (sql.includes("INSERT INTO secrets") ? [] : []));
    process.env.KOSHA_SECRETS_KEY = "ab".repeat(32);
    expect(await runCli(["store-key", "--name", "google-sa", "--file", keyPath], { db, cfg, log: () => {} })).toBe(0);
    delete process.env.KOSHA_SECRETS_KEY;
    expect(await runCli(["store-key", "--name", "google-sa", "--file", keyPath], { db, cfg, log: () => {} })).toBe(1);
  });

  it("add --secret checks the secret exists before inserting the source", async () => {
    process.env.KOSHA_SECRETS_KEY = "ab".repeat(32);
    const logged: string[] = [];
    const db = cliDb((sql) => {
      if (sql.includes("FROM secrets")) return []; // not stored
      if (sql.includes("INSERT INTO sources")) return [row];
      return [];
    });
    const code = await runCli(["add", "--adapter", "google", "--entity", "someone", "--secret", "google-sa"], { db, cfg, log: (l) => logged.push(l) });
    expect(code).toBe(1);
    expect(logged.join("\n")).toContain('secret "google-sa" not found');
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO sources"))).toBe(false);
    delete process.env.KOSHA_SECRETS_KEY;
  });

  it("store-key rejects invalid JSON and google-named keys without the SA shape", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kosha-cli-"));
    const badJson = join(dir, "bad.json");
    writeFileSync(badJson, "{not json");
    const logged: string[] = [];
    process.env.KOSHA_SECRETS_KEY = "ab".repeat(32);
    expect(await runCli(["store-key", "--name", "other", "--file", badJson], { db: cliDb(), cfg, log: (l) => logged.push(l) })).toBe(1);
    expect(logged.join("\n")).toContain("not valid JSON");
    const notSa = join(dir, "not-sa.json");
    writeFileSync(notSa, JSON.stringify({ hello: "world" }));
    expect(await runCli(["store-key", "--name", "google-sa", "--file", notSa], { db: cliDb(), cfg, log: (l) => logged.push(l) })).toBe(1);
    expect(logged.join("\n")).toContain("client_email");
    delete process.env.KOSHA_SECRETS_KEY;
  });
});