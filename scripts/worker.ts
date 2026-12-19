import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { ADAPTERS, type Adapter } from "../src/adapters";
import { captureTurns } from "../src/capture";
import { loadConfig, type KoshaConfig } from "../src/config";
import { createDb, type Db } from "../src/db";
import { createDecisionDeps } from "../src/decision-deps";
import { createEmbedder, type Embedder } from "../src/embed";
import { linkStored } from "../src/edges";
import { createDistiller, createJudge, type Distiller, type Judge } from "../src/llm";
import { remember } from "../src/remember";
import { listSources, setSourceRunState, type SourceRow } from "../src/sources";
import { getSecret, loadSecretsKey } from "../src/secrets";
import { DEFAULT_SCHEDULE, shouldRun } from "../src/schedule";
import { getSettings, mergeRuntimeConfig, type RuntimeSettings } from "../src/settings";
import type { Validator } from "../src/validator";

export interface WorkerDeps {
  db: Db;
  cfg: KoshaConfig;
  embed: Embedder;
  judge: Judge;
  distill: Distiller;
  validate?: Validator;
  /** Loaded lazily — only sources with a secret name need it. */
  secretsKey?: Buffer;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
}

export interface SourceRunSummary {
  stored: number;
  duplicates: number;
  rejected: number;
  unvalidated: number;
  skipped: number;
  failed: number;
}

const DEFAULT_INTERVAL_MS = 300_000;

async function resolveEntity(deps: WorkerDeps, cache: Map<string, string | null>, name: string): Promise<string | null> {
  if (!cache.has(name)) {
    const rows = await deps.db.query<{ id: string }>("SELECT id FROM entities WHERE name = $1", [name]);
    cache.set(name, rows[0]?.id ?? null);
  }
  return cache.get(name) ?? null;
}

/** One source pass: collect → per-item packet dedupe → captureTurns →
 *  edges → cursor. Mirrors scripts/backfill.ts packet semantics exactly. */
export async function runSource(deps: WorkerDeps, row: SourceRow, adapters: Record<string, Adapter> = ADAPTERS): Promise<SourceRunSummary> {
  const adapter = adapters[row.adapter];
  if (!adapter) throw new Error(`unknown adapter "${row.adapter}"`);
  const secret = row.secret ? await getSecret(deps.db, (deps.secretsKey ??= loadSecretsKey()), row.secret) : undefined;
  const result = await adapter.collect(row, { db: deps.db, cfg: deps.cfg, log: deps.log, fetchImpl: deps.fetchImpl }, secret);
  const summary: SourceRunSummary = { stored: 0, duplicates: 0, rejected: 0, unvalidated: 0, skipped: result.skipped ?? 0, failed: result.failed ?? 0 };
  // Adapter section failures hold their own section cursor inside collect();
  // only item-level failures hold the merged source cursor.
  let itemFailed = 0;
  const entityCache = new Map<string, string | null>();
  const writePacket = async (
    entityId: string,
    sha: string,
    ref: string,
    inserted: number,
    superseded: number,
    duplicates: number,
    rejected: number,
    failed: boolean,
  ): Promise<string | null> => {
    const rows = await deps.db.query<{ id: string }>(
      `INSERT INTO backfilled_files (entity_id, sha256, path, session_id, inserted, superseded, duplicate, rejected, failed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (entity_id, sha256) DO UPDATE SET
         path = EXCLUDED.path, session_id = EXCLUDED.session_id,
         inserted = EXCLUDED.inserted, superseded = EXCLUDED.superseded,
         duplicate = EXCLUDED.duplicate, rejected = EXCLUDED.rejected,
         failed = EXCLUDED.failed, processed_at = now()
       RETURNING id`,
      [entityId, sha, ref, ref, inserted, superseded, duplicates, rejected, failed],
    );
    return rows[0]?.id ?? null;
  };
  for (const item of result.items) {
    const entity = item.entity ?? row.entity;
    try {
      const entityId = await resolveEntity(deps, entityCache, entity);
      if (!entityId) {
        // Fail-closed: an unresolvable entity is a failed item, not a skip —
        // the cursor must hold so the item retries once the entity exists.
        deps.log(`worker: entity "${entity}" not found — holding cursor for ${item.ref}`);
        summary.failed++;
        itemFailed++;
        continue;
      }
      const sha = item.sha ?? createHash("sha256").update(item.text).digest("hex");
      const seen = await deps.db.query(
        "SELECT 1 FROM backfilled_files WHERE entity_id = $1 AND sha256 = $2 AND NOT failed",
        [entityId, sha],
      );
      if (seen.length > 0) {
        summary.skipped++;
        continue;
      }
      const outcome = await captureTurns(
        {
          distill: deps.distill,
          validate: deps.validate,
          log: deps.log,
          remember: (category, content) =>
            remember(
              {
                db: deps.db,
                cfg: deps.cfg,
                embed: deps.embed,
                judge: deps.judge,
                // captureTurns only calls remember after the validator kept
                // the candidate, so the stamp is always "run". `by` is the
                // connector, per the provenance audit rule.
                provenance: {
                  session_id: item.ref,
                  machine: "kosha-worker",
                  cwd: "",
                  model: null,
                  by: `connector/${row.adapter}`,
                  validation: "run",
                },
              },
              { category, content, entity },
            ),
        },
        { text: item.text },
      );
      let inserted = 0;
      let superseded = 0;
      let duplicates = 0;
      let rejected = 0;
      for (const r of outcome.stored) {
        if (r.action === "inserted") inserted++;
        else if (r.action === "superseded") superseded++;
        else if (r.action === "duplicate") duplicates++;
        else rejected++;
      }
      const rejectedTotal = rejected + outcome.rejected; // validator rejects too (backfill parity)
      summary.stored += inserted + superseded;
      summary.duplicates += duplicates;
      summary.rejected += rejectedTotal;
      // Validator outage (spec §B1 fail-closed): nothing stored, the packet
      // is recorded failed=true (evidence + retryable via the NOT-failed skip
      // filter), no edges are linked, and the cursor is held.
      if (outcome.unvalidated > 0) {
        summary.failed++;
        itemFailed++;
        summary.unvalidated += outcome.unvalidated;
        deps.log(`worker: item ${item.ref} unvalidated (${outcome.unvalidated}) — validator outage, kept for retry`);
        await writePacket(entityId, sha, item.ref, inserted, superseded, duplicates, rejectedTotal, true);
        continue;
      }
      summary.unvalidated += outcome.unvalidated;
      const packet = await writePacket(entityId, sha, item.ref, inserted, superseded, duplicates, rejectedTotal, false);
      // Best-effort linkage (spec §B1): a lost edge never fails the run.
      try {
        await linkStored(
          deps.db,
          packet,
          outcome.stored.flatMap((r) => ("id" in r ? [r.id] : [])),
        );
      } catch {
        // B2 can re-derive edges from memories + provenance.
      }
    } catch (error) {
      // No packet was written, so the sha dedupe retries this item next tick.
      summary.failed++;
      itemFailed++;
      deps.log(`worker: item ${item.ref} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // Item-level failures hold the whole source cursor for retry. Adapter
  // section failures (result.failed > 0) already held their own section
  // cursors inside collect(), so the merged healthy cursors still persist.
  await setSourceRunState(deps.db, row.id, {
    ...(itemFailed === 0 ? { cursor: result.cursor } : {}),
    error:
      itemFailed > 0
        ? `${summary.failed} item(s) failed; cursor held for retry`
        : (result.failed ?? 0) > 0
          ? `${result.failed} adapter section failure(s); healthy cursors saved, failing section held`
          : null,
  });
  return summary;
}

export async function tick(deps: WorkerDeps, adapters: Record<string, Adapter> = ADAPTERS, now: Date = new Date()): Promise<void> {
  let rows: SourceRow[];
  try {
    rows = await listSources(deps.db, true);
  } catch (error) {
    // Transient DB blip: log and skip the tick rather than crash the process.
    deps.log(`worker: listSources failed: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  for (const row of rows) {
    if (!shouldRun(row.schedule ?? DEFAULT_SCHEDULE, row.last_run_at ? new Date(row.last_run_at) : null, now)) continue;
    try {
      const summary = await runSource(deps, row, adapters);
      deps.log(
        `worker: ${row.adapter}/${row.entity} — stored=${summary.stored} dup=${summary.duplicates} rejected=${summary.rejected} unvalidated=${summary.unvalidated} skipped=${summary.skipped}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log(`worker: ${row.adapter}/${row.entity} failed: ${message}`);
      try {
        await setSourceRunState(deps.db, row.id, { error: message });
      } catch {
        // DB down — nothing else to do; the next tick retries.
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  const embed = createEmbedder(cfg);
  const log = (line: string) => console.log(line);
  const raw = process.env.KOSHA_WORKER_INTERVAL_MS;
  const intervalMs = raw === undefined ? DEFAULT_INTERVAL_MS : Number(raw);
  if (!Number.isFinite(intervalMs) || intervalMs < 5_000) {
    console.error(`kosha worker: KOSHA_WORKER_INTERVAL_MS must be a number >= 5000, got ${JSON.stringify(raw)}`);
    process.exit(1);
  }
  let running = false;
  const runTick = async (): Promise<void> => {
    // Phase 7 / D2: dashboard settings merge per tick — judge/validator
    // overrides take effect without a restart. A pre-migration tick (no
    // settings table yet) falls back to file config.
    let settings: RuntimeSettings = {};
    try {
      settings = await getSettings(db);
    } catch {
      // settings table missing: env defaults stand
    }
    const merged = mergeRuntimeConfig(cfg, settings);
    const decision = createDecisionDeps(merged);
    const deps: WorkerDeps = {
      db,
      cfg: merged,
      embed,
      judge: decision.judge ?? createJudge(merged),
      distill: createDistiller(merged),
      validate: decision.validate,
      log,
    };
    await tick(deps);
  };
  const guarded = (): void => {
    if (running) return; // never overlap ticks
    running = true;
    runTick()
      .catch((error: unknown) => log(`worker: tick failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        running = false;
      });
  };
  guarded();
  const timer = setInterval(guarded, intervalMs);
  const stop = async (): Promise<void> => {
    clearInterval(timer);
    await db.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}