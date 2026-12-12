import { loadConfig } from "../src/config.js";
import { createDb } from "../src/db.js";
import { applySchema } from "../src/migrate.js";

const cfg = loadConfig(process.cwd());
const db = createDb(cfg.dsn);
try {
  await applySchema(db, cfg.embeddingDim);
  console.log(`schema applied (vector(${cfg.embeddingDim}))`);
} finally {
  await db.close();
}
