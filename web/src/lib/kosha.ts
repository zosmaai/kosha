import "server-only";
import { loadConfig, type KoshaConfig } from "@kosha/config";
import { createDb, type Db } from "@kosha/db";
import { createDecisionDeps } from "@kosha/decision-deps";
import { createEmbedder, type Embedder } from "@kosha/embed";
import { createDistiller, createJudge, type Distiller, type Judge } from "@kosha/llm";
import type { Reranker } from "@kosha/reranker";
import type { Validator } from "@kosha/validator";

interface Deps {
  cfg: KoshaConfig;
  db: Db;
  embed: Embedder;
  judge: Judge;
  distill: Distiller;
  validate?: Validator;
  rerank?: Reranker;
}

let cached: Deps | undefined;

/** One config read and pool per process; the service env is the only source. */
export function koshaDeps(): Deps {
  if (cached) return cached;
  const cfg = loadConfig(process.cwd(), process.env);
  cached = { cfg, db: createDb(cfg.dsn), embed: createEmbedder(cfg), judge: createJudge(cfg), distill: createDistiller(cfg), ...createDecisionDeps(cfg) };
  return cached;
}
