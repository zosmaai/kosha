import "server-only";
import { loadConfig, type KoshaConfig } from "@kosha/config";
import { createDb, type Db } from "@kosha/db";
import { createDecisionDeps } from "@kosha/decision-deps";
import { createEmbedder, type Embedder } from "@kosha/embed";
import { createDistiller, createJudge, type Distiller, type Judge } from "@kosha/llm";
import type { Reranker } from "@kosha/reranker";
import { getSettings, mergeRuntimeConfig, type RuntimeSettings } from "@kosha/settings";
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

interface Base {
  cfg: KoshaConfig;
  db: Db;
  embed: Embedder;
}

let cached: Base | undefined;

/** One config read, pool and embedder per process; the service env is the source. */
function base(): Base {
  if (cached) return cached;
  const cfg = loadConfig(process.cwd(), process.env);
  cached = { cfg, db: createDb(cfg.dsn), embed: createEmbedder(cfg) };
  return cached;
}

function buildDeps(b: Base, cfg: KoshaConfig): Deps {
  const decision = createDecisionDeps(cfg);
  return {
    cfg,
    db: b.db,
    embed: b.embed,
    // decision layer wins when configured; same precedence as the old spread.
    judge: decision.judge ?? createJudge(cfg),
    distill: createDistiller(cfg),
    validate: decision.validate,
    // recallRerank=false disables rerank for recall only; validate/judge stay on.
    rerank: cfg.recallRerank === false ? undefined : decision.rerank,
    recallMinScore: cfg.recallMinScore,
    recallWeights: cfg.recallFusionWeights,
  };
}

/** File-config deps. For consumers that need only db/cfg (sources, users,
 *  directory, profile, graph) — no settings lookup, no per-request work. */
export function koshaDeps(): Deps {
  const b = base();
  return buildDeps(b, b.cfg);
}

/** Runtime deps (Phase 7 / D2): dashboard settings (settings table) merged
 *  over file config per call — recall knobs and the judge endpoint take
 *  effect without a restart. One small PK lookup per request; construction
 *  is pure. A pre-migration DB (no settings table) falls back to env. */
export async function runtimeDeps(): Promise<Deps> {
  const b = base();
  let settings: RuntimeSettings = {};
  try {
    settings = await getSettings(b.db);
  } catch {
    // settings table missing: env defaults stand
  }
  return buildDeps(b, mergeRuntimeConfig(b.cfg, settings));
}
