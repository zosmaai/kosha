import { loadConfig } from "../src/config";
import { createDb } from "../src/db";
import { applySchema } from "../src/migrate";

const cfg = loadConfig(process.cwd());
const db = createDb(cfg.dsn);
try {
  // One-time rename: upload_tokens -> agent_tokens (bearer auth is no longer MCP-only).
  const tables = await db.query<{ old: string | null; new: string | null }>("SELECT to_regclass('public.upload_tokens') AS old, to_regclass('public.agent_tokens') AS new");
  if (tables[0]?.old && !tables[0]?.new) {
    await db.query("ALTER TABLE upload_tokens RENAME TO agent_tokens");
    await db.query("ALTER INDEX IF EXISTS upload_tokens_user RENAME TO agent_tokens_user");
    console.log("migrated: upload_tokens -> agent_tokens");
  }
  // Entity bio column (live-memory spec): plain ADD COLUMN — DDL runs once via npm run migrate.
  await db.query("ALTER TABLE entities ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT ''");
  await applySchema(db, cfg.embeddingDim);
  console.log(`schema applied (vector(${cfg.embeddingDim}))`);
} finally {
  await db.close();
}
