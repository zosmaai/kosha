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
});