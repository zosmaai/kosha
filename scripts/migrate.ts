import { pathToFileURL } from "node:url";
import { loadConfig } from "../src/config";
import { createDb, type Db } from "../src/db";
import { applySchema } from "../src/migrate";

export async function runMigrations(db: Db, embeddingDim: number): Promise<void> {
  // One-time rename: upload_tokens -> agent_tokens (bearer auth is no longer MCP-only).
  // to_regclass-guarded, so it is safe on a fresh DB where neither table exists.
  const tables = await db.query<{ old: string | null; new: string | null }>("SELECT to_regclass('public.upload_tokens') AS old, to_regclass('public.agent_tokens') AS new");
  if (tables[0]?.old && !tables[0]?.new) {
    await db.query("ALTER TABLE upload_tokens RENAME TO agent_tokens");
    await db.query("ALTER INDEX IF EXISTS upload_tokens_user RENAME TO agent_tokens_user");
    console.log("migrated: upload_tokens -> agent_tokens");
  }
  await applySchema(db, embeddingDim);
  // Entity bio column (live-memory spec). Runs AFTER applySchema: a fresh DB
  // gets `entities` from CREATE TABLE first, an existing DB gets the column
  // here. ADD COLUMN IF NOT EXISTS is idempotent (Postgres 9.6+).
  await db.query("ALTER TABLE entities ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT ''");
  // Entity visibility (read governance). Same fresh-DB ordering rule as bio:
  // a fresh DB gets the column from CREATE TABLE first, an existing DB here.
  await db.query(
    `ALTER TABLE entities ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'restricted'))`,
  );
  // Content hash column (Phase 3 / B1, E3 import dedup). Same fresh-DB ordering
  // rule as bio: runs after applySchema has created memories.
  await db.query("ALTER TABLE memories ADD COLUMN IF NOT EXISTS content_hash text");
  // Per-source worker schedule (Phase 7 / D1). Same fresh-DB ordering rule as
  // bio: an existing DB gets the column here; a fresh DB gets it from CREATE TABLE.
  await db.query(
    `ALTER TABLE sources ADD COLUMN IF NOT EXISTS schedule jsonb NOT NULL DEFAULT '{"mode":"on-change"}'::jsonb`,
  );
  // Replication role for the backup sidecar (Phase 8 / E1): WAL-G streams WAL
  // over a dedicated REPLICATION connection, never the brain superuser.
  // Idempotent: duplicate_object (42710) means the role already exists.
  // Password comes from env only; quotes are doubled, never interpolated raw.
  const replicationPassword = process.env.KOSHA_DB_REPLICATION_PASSWORD;
  if (replicationPassword) {
    try {
      await db.query(
        `CREATE ROLE kosha_replicator LOGIN REPLICATION PASSWORD '${replicationPassword.replace(/'/g, "''")}'`,
      );
      console.log("migrated: created replication role kosha_replicator");
    } catch (err) {
      if ((err as { code?: string }).code !== "42710") throw err;
      // Role exists: keep its password in sync with the env (CREATE ROLE ...
      // PASSWORD is ignored on 42710, so a changed env would never apply).
      await db.query(
        `ALTER ROLE kosha_replicator WITH LOGIN REPLICATION PASSWORD '${replicationPassword.replace(/'/g, "''")}'`,
      );
      console.log("migrated: updated replication role kosha_replicator password");
    }
    // pg_backup_start/stop and pg_switch_wal are EXECUTE-grantable (not
    // superuser-only), so backup-push can run as kosha_replicator; pg_monitor
    // covers wal-g's monitoring reads. Both grants are idempotent.
    await db.query(
      "GRANT EXECUTE ON FUNCTION pg_backup_start(text, boolean), pg_backup_stop(boolean), pg_switch_wal() TO kosha_replicator",
    );
    await db.query("GRANT pg_monitor TO kosha_replicator");
  } else {
    console.warn(
      "warning: KOSHA_DB_REPLICATION_PASSWORD unset — replication role kosha_replicator not created; WAL-G streaming cannot authenticate",
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  try {
    await runMigrations(db, cfg.embeddingDim);
    console.log(`schema applied (vector(${cfg.embeddingDim}))`);
  } finally {
    await db.close();
  }
}