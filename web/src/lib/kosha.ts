import "server-only";
import { loadConfig, type KoshaConfig } from "@kosha/config";
import { createDb, type Db } from "@kosha/db";
import { createEmbedder, type Embedder } from "@kosha/embed";
import { createJudge, type Judge } from "@kosha/llm";

interface Deps {
  cfg: KoshaConfig;
  db: Db;
  embed: Embedder;
  judge: Judge;
}

let cached: Deps | undefined;

/** One config read and pool per process; the service env is the only source. */
export function koshaDeps(): Deps {
  if (cached) return cached;
  const cfg = loadConfig(process.cwd(), process.env);
  cached = { cfg, db: createDb(cfg.dsn), embed: createEmbedder(cfg), judge: createJudge(cfg) };
  return cached;
}