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
  recallMinScore: number;
  recallWeights: [number, number];
}

let cached: Deps | undefined;

/** One config read and pool per process; the service env is the only source. */
export function koshaDeps(): Deps {
  if (cached) return cached;
  const cfg = loadConfig(process.cwd(), process.env);
  const decision = createDecisionDeps(cfg);
  cached = {
    cfg,
    db: createDb(cfg.dsn),
    embed: createEmbedder(cfg),
    // decision layer wins when configured; same precedence as the old spread.
    judge: decision.judge ?? createJudge(cfg),
    distill: createDistiller(cfg),
    validate: decision.validate,
    // recallRerank=false disables rerank for recall only; validate/judge stay on.
    rerank: cfg.recallRerank === false ? undefined : decision.rerank,
    recallMinScore: cfg.recallMinScore,
    recallWeights: cfg.recallFusionWeights,
  };
  return cached;
}