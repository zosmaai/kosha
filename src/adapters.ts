import { globSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { inferFormat } from "../scripts/backfill";
import type { KoshaConfig } from "./config";
import type { Db } from "./db";
import { parseClaudeText, parseOpencodeText, parseSessionText } from "./session";
import type { SourceRow } from "./sources";
import { googleAdapter } from "./google";

/** One ingestible unit from any adapter: raw material for captureTurns
 *  (chunked internally), a stable ref for provenance, optional entity
 *  override (per-mailbox mapping, spec §C2). */
export interface SourceItem {
  text: string;
  ref: string;
  entity?: string;
  /** Precomputed dedupe key (sha256 of the raw source bytes). When absent the
   *  worker hashes `text`; sessions sets it so its packets match backfill's
   *  raw-file sha keys exactly (Task 4 parity). */
  sha?: string;
}

export interface CollectResult {
  items: SourceItem[];
  /** Per-adapter incremental state, persisted after a clean pass. */
  cursor: Record<string, unknown>;
  skipped?: number;
  /** Items the adapter could not fetch/validate — diagnostic only: each
   *  adapter holds its failing scope's cursor inside collect(), so the worker
   *  persists the merged cursor on adapter section failures; only item-level
   *  failures (ingest/remember) hold the worker cursor. */
  failed?: number;
}

export interface AdapterDeps {
  db: Db;
  cfg: KoshaConfig;
  log: (line: string) => void;
  /** Tests inject a fake; production uses global fetch. */
  fetchImpl?: typeof fetch;
}

/** Declarative adapter contract (spec §C3): built-ins ship in code (PRs);
 *  source instances are config rows. No user-supplied code, ever. */
export interface Adapter {
  type: string;
  /** Validate + normalize raw config; throw SourceConfigError on bad shape. */
  parseConfig(raw: unknown): Record<string, unknown>;
  /** Entity names the config references beyond the source entity (per-mailbox
   *  overrides, spec §C2). The CLI/API validate these against the entities
   *  table at add/update time. */
  entityRefs?(config: Record<string, unknown>): string[];
  collect(row: SourceRow, deps: AdapterDeps, secret?: string): Promise<CollectResult>;
}

/** Sessions are push-based (connectors → upload-sessions → staging, nightly
 *  sweep). As a registry adapter it lets the worker drain the staging dir on
 *  a schedule too; packet sha dedupe makes overlap with nightly-sweep safe.
 *  The worker never deletes files — cleanup stays with backfill/nightly. */
export const sessionsAdapter: Adapter = {
  type: "sessions",
  parseConfig(): Record<string, unknown> {
    return {};
  },
  async collect(row: SourceRow, deps: AdapterDeps): Promise<CollectResult> {
    // `||` not `??`: compose sets KOSHA_STAGING_DIR to "" when unset.
    const root = process.env.KOSHA_STAGING_DIR || join(homedir(), "kosha-staging");
    const entityDir = join(root, row.entity);
    const files = [...globSync(join(entityDir, "{pi,claude,opencode}", "*.jsonl")), ...globSync(join(entityDir, "*.jsonl"))].sort();
    const items: SourceItem[] = [];
    for (const file of files) {
      try {
        const format = inferFormat(file, row.entity);
        const raw = readFileSync(file, "utf8");
        const fallback = basename(file, ".jsonl");
        const doc = format === "claude" ? parseClaudeText(raw, fallback) : format === "opencode" ? parseOpencodeText(raw, fallback) : parseSessionText(raw, fallback);
        if (!doc.text.trim()) continue;
        // sha over the raw bytes — the same dedupe key backfill.ts writes,
        // so worker and nightly-sweep packets never collide or double-write.
        items.push({ text: doc.text, ref: `staging:${basename(file)}`, sha: createHash("sha256").update(raw).digest("hex") });
      } catch (error) {
        deps.log(`sessions: skip ${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { items, cursor: row.cursor ?? {} };
  },
};

export const ADAPTERS: Record<string, Adapter> = { google: googleAdapter, sessions: sessionsAdapter };