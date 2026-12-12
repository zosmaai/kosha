import { loadConfig } from "../src/config";
import { createDb } from "../src/db";
import { applySchema } from "../src/migrate";

const cfg = loadConfig(process.cwd());
const db = createDb(cfg.dsn);
try {
  await applySchema(db, cfg.embeddingDim);
  console.log(`schema applied (vector(${cfg.embeddingDim}))`);
} finally {
  await db.close();
}
