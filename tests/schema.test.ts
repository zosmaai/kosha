import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const schema = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "schema.sql"), "utf8");

describe("schema", () => {
  it("names the token table agent_tokens with its index", () => {
    expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS agent_tokens \(/);
    expect(schema).toMatch(/CREATE INDEX IF NOT EXISTS agent_tokens_user/);
    expect(schema).not.toMatch(/upload_tokens/);
  });

  it("declares content_hash on memories", () => {
    expect(schema).toMatch(/content_hash\s+text/);
  });

  it("declares the link-edge table with kind checks and unique emission guards", () => {
    expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS memory_edges \(/);
    expect(schema).toMatch(/kind\s+text NOT NULL CHECK \(kind IN \('related', 'derives-from'\)\)/);
    expect(schema).toMatch(/memory_edges_related_uniq/);
    expect(schema).toMatch(/memory_edges_derives_uniq/);
  });

  it("declares the schedule column and the settings table", () => {
    expect(schema).toMatch(/schedule\s+jsonb NOT NULL DEFAULT '\{"mode":"on-change"\}'/);
    expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS settings \(/);
  });

  it("declares entity visibility with its check", () => {
    expect(schema).toMatch(/visibility\s+text NOT NULL DEFAULT 'public' CHECK \(visibility IN \('public', 'restricted'\)\)/);
  });
});
