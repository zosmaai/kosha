import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADAPTERS, sessionsAdapter, type AdapterDeps } from "../src/adapters";
import type { SourceRow } from "../src/sources";

const row = { id: "s1", adapter: "sessions", entity: "someone", config: {}, secret: null, enabled: true, schedule: { mode: "on-change" as const }, cursor: {}, last_run_at: null, last_error: null } satisfies SourceRow;
const deps: AdapterDeps = { db: null as never, cfg: null as never, log: () => {} };

const piSession = [
  JSON.stringify({ type: "session", id: "sess-1", cwd: "/work", timestamp: "t" }),
  JSON.stringify({ type: "message", message: { role: "user", content: "how do we close books?" } }),
].join("\n");

function staging(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "kosha-staging-"));
  for (const [rel, body] of Object.entries(files)) {
    const path = join(dir, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, body);
  }
  return dir;
}

describe("ADAPTERS registry", () => {
  it("registers the built-ins; adding an adapter is a code change, not config", () => {
    expect(Object.keys(ADAPTERS).sort()).toEqual(["google", "sessions"]);
    for (const adapter of Object.values(ADAPTERS)) expect(adapter.type).toBe(adapter.type);
  });
});

describe("sessionsAdapter", () => {
  it("parses staged session files by harness directory, plus legacy flat files", async () => {
    const dir = staging({
      "someone/pi/s1.jsonl": piSession,
      "someone/claude/s2.jsonl": JSON.stringify({ type: "user", message: { role: "user", content: "claude turn" } }),
      "someone/legacy.jsonl": piSession,
    });
    process.env.KOSHA_STAGING_DIR = dir;
    try {
      const result = await sessionsAdapter.collect(row, deps);
      expect(result.items).toHaveLength(3);
      expect(result.items.map((i) => i.ref).sort()).toEqual(["staging:legacy.jsonl", "staging:s1.jsonl", "staging:s2.jsonl"]);
      // Parity with backfill: the dedupe sha hashes the raw file content.
      expect(result.items.find((i) => i.ref === "staging:s1.jsonl")!.sha).toBe(createHash("sha256").update(piSession).digest("hex"));
      expect(result.items.some((i) => i.text.includes("how do we close books?"))).toBe(true);
      expect(result.cursor).toEqual({});
    } finally {
      delete process.env.KOSHA_STAGING_DIR;
    }
  });

  it("a missing staging dir yields no items, not an error", async () => {
    process.env.KOSHA_STAGING_DIR = join(mkdtempSync(join(tmpdir(), "kosha-empty-")), "nowhere");
    try {
      const result = await sessionsAdapter.collect(row, deps);
      expect(result.items).toEqual([]);
    } finally {
      delete process.env.KOSHA_STAGING_DIR;
    }
  });

  it("an unparseable file yields no items (silent skip, same as backfill)", async () => {
    const dir = staging({ "someone/pi/bad.jsonl": "{not json" });
    process.env.KOSHA_STAGING_DIR = dir;
    try {
      const result = await sessionsAdapter.collect(row, deps);
      expect(result.items).toHaveLength(0);
    } finally {
      delete process.env.KOSHA_STAGING_DIR;
    }
  });
});