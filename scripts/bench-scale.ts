/**
 * F1 scale bench. Seeds KOSHA_SCALE_MEMORIES (default 1,000,000) synthetic
 * memories with link edges into a bench-owned database. It measures the FULL
 * recall pipeline at scale: recall@5, p50/p95 latency, judge throughput.
 * Roadmap Phase 10 / ZOS-390. Honest numbers, published method. There is no
 * target gate here: the fixture targets (scripts/bench.ts TARGETS) are
 * corpus-sized, so at 1M the run reports, it does not pass/fail on recall.
 *
 * SAFETY: the same bench guard as scripts/bench.ts (assertBenchDb). The DSN
 * must name a bench-owned database, never the live DB.
 * Env (needed): KOSHA_BENCH_DSN, KOSHA_ENDPOINT, KOSHA_EMBEDDING_MODEL,
 * KOSHA_EMBEDDING_DIM, KOSHA_DECISION_ENDPOINT.
 * Env (optional): KOSHA_SCALE_MEMORIES (default 1000000, >= 100),
 * KOSHA_SCALE_QUERIES (default 64, 1-72: scale-gen caps at 3 per topic so the
 * relevant sets stay FTS-disjoint), KOSHA_SCALE_SEED (default 42,
 * integer), KOSHA_SCALE_EMBED_CONCURRENCY (default 8, 1-64),
 * KOSHA_RECALL_MIN_SCORE / KOSHA_RECALL_FUSION_WEIGHTS (override recall
 * knobs, same validation as bench.ts), KOSHA_LLM_MODEL / KOSHA_JUDGE_MODEL
 * (recorded in results when present).
 *
 * Usage: npm run bench:scale   (devserver, hours at 1M, run under tmux)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { DEFAULT_RECALL_FUSION_WEIGHTS, DEFAULT_RECALL_MIN_SCORE } from "../src/config";
import { createDb, vectorLiteral, type Db } from "../src/db";
import { createEmbedder, type Embedder } from "../src/embed";
import { createReranker, type Reranker } from "../src/reranker";
import { recall } from "../src/recall";
import { runMigrations } from "./migrate";
import { assertBenchDb } from "./bench";
import { mean, noiseRate, percentile, precisionInTopK, recallAtK } from "./bench-metrics";
import { generateScaleCorpus } from "./scale-gen";

const K = 5;
const BATCH = 2000; // memory rows per INSERT, the embed pool works one batch at a time
const EDGE_BATCH = 500;
const PROVENANCE = JSON.stringify({
  session_id: null, machine: "bench", cwd: "/bench-scale", model: null, dedup: "run", validation: "run",
});

/** Fixed-concurrency map: results in input order, at most `concurrency` in flight. */
async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

export async function withRetry<T>(fn: () => Promise<T>, attempts: number, backoffMs: number): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  throw lastError;
}

function positiveInt(name: string, value: number, max?: number): number {
  if (!Number.isInteger(value) || value < 1 || (max !== undefined && value > max)) {
    throw new Error(`${name} must be an integer${max ? ` 1-${max}` : " >= 1"}, got ${value}`);
  }
  return value;
}

async function main(): Promise<void> {
  const env = process.env;
  const benchDsn = env.KOSHA_BENCH_DSN;
  const endpoint = env.KOSHA_ENDPOINT;
  const embeddingModel = env.KOSHA_EMBEDDING_MODEL;
  const embeddingDim = Number(env.KOSHA_EMBEDDING_DIM);
  const decisionEndpoint = env.KOSHA_DECISION_ENDPOINT;
  if (!benchDsn) throw new Error("KOSHA_BENCH_DSN is needed (a bench-owned database, never the live DSN)");
  if (!endpoint) throw new Error("KOSHA_ENDPOINT is needed for the bench");
  if (!embeddingModel) throw new Error("KOSHA_EMBEDDING_MODEL is needed for the bench");
  if (!decisionEndpoint) throw new Error("KOSHA_DECISION_ENDPOINT is needed for the bench");
  if (!Number.isFinite(embeddingDim) || embeddingDim <= 0) throw new Error("KOSHA_EMBEDDING_DIM must be a positive number");
  const scaleMemories = positiveInt("KOSHA_SCALE_MEMORIES", Number(env.KOSHA_SCALE_MEMORIES ?? 1000000));
  if (scaleMemories < 100) throw new Error(`KOSHA_SCALE_MEMORIES must be >= 100, got ${scaleMemories}`);
  const scaleQueries = positiveInt("KOSHA_SCALE_QUERIES", Number(env.KOSHA_SCALE_QUERIES ?? 64), 10000);
  const scaleSeed = Number(env.KOSHA_SCALE_SEED ?? 42);
  if (!Number.isInteger(scaleSeed)) throw new Error(`KOSHA_SCALE_SEED must be an integer, got ${scaleSeed}`);
  const concurrency = positiveInt("KOSHA_SCALE_EMBED_CONCURRENCY", Number(env.KOSHA_SCALE_EMBED_CONCURRENCY ?? 8), 64);
  const minScore = Number(env.KOSHA_RECALL_MIN_SCORE ?? DEFAULT_RECALL_MIN_SCORE);
  if (!Number.isInteger(minScore) || minScore < 0 || minScore > 4) {
    throw new Error("KOSHA_RECALL_MIN_SCORE must be an integer 0-4");
  }
  const weightsRaw = (env.KOSHA_RECALL_FUSION_WEIGHTS ?? DEFAULT_RECALL_FUSION_WEIGHTS.join(",")).split(",").map(Number);
  if (weightsRaw.length !== 2 || !weightsRaw.every((w) => Number.isFinite(w) && w > 0)) {
    throw new Error("KOSHA_RECALL_FUSION_WEIGHTS must be two positive numbers 'vector,fts'");
  }
  const weights = weightsRaw as [number, number];

  const db = createDb(benchDsn);
  // Guard BEFORE any DDL/migrations: a misconfigured DSN must never touch another database.
  await assertBenchDb(db);
  await db.query('CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY)');
  // A previous run may have left rows behind: the migration's incremental
  // HNSW build over stale rows takes hours and wedges the runner before the
  // bulk-build path is ever reached. Clear leftovers first; on a fresh
  // database the tables do not exist yet and 42P01 is expected.
  try {
    await db.query("TRUNCATE memory_edges, memories, backfilled_files, entities");
  } catch (err) {
    if ((err as { code?: string }).code !== "42P01") throw err;
  }
  await runMigrations(db, embeddingDim);
  // Same reset as scripts/bench.ts seed(). Without it a second run dies on the
  // entities.name UNIQUE constraint and stale rows survive. backfilled_files
  // references entities, so it must go too (Postgres FK rule).
  await db.query("TRUNCATE memory_edges, memories, backfilled_files, entities");
  // Drop the HNSW index migrations just created; bulk-built after seeding instead.
  await db.query("DROP INDEX IF EXISTS memories_hnsw");
  const embed = createEmbedder({ endpoint, embeddingModel, embeddingDim });
  const rerank: Reranker = createReranker({
    decisionEndpoint,
    decisionTimeoutMs: Number(env.KOSHA_DECISION_TIMEOUT_MS ?? 60000),
  });

  const failures = { embed: 0, rerank: 0 };
  const countedEmbed: Embedder = async (text) => {
    try { return await withRetry(() => embed(text), 3, 5000); } catch (e) { failures.embed++; throw e; }
  };
  // Probe both endpoints once up front. A dead endpoint would otherwise make
  // every query quietly degrade while still printing plausible numbers.
  await countedEmbed("endpoint probe");
  const countedRerankProbe = async (): Promise<void> => {
    try { await rerank({ query: "probe", hits: [{ id: "p", text: "probe memory" }] }); }
    catch (e) { failures.rerank++; throw e; }
  };
  await countedRerankProbe();

  const corpus = generateScaleCorpus({ memories: scaleMemories, queries: scaleQueries, seed: scaleSeed });

  // ---- seed ----
  const t0 = performance.now();
  const entityIds = new Map<string, string>();
  for (const e of corpus.entities) {
    const [row] = await db.query<{ id: string }>(
      "INSERT INTO entities (kind, name, bio) VALUES ($1, $2, $3) RETURNING id",
      [e.kind, e.name, e.bio],
    );
    entityIds.set(e.name, row.id);
  }
  const keyToUuid = new Map<string, string>();
  const uuidToKey = new Map<string, string>();
  const superseded: { key: string; replacement: string }[] = [];
  for (let start = 0; start < corpus.memories.length; start += BATCH) {
    const batch = corpus.memories.slice(start, start + BATCH);
    const vecs = await mapPool(batch, concurrency, (m) => countedEmbed(m.content));
    const values: string[] = [];
    const params: unknown[] = [];
    batch.forEach((m, i) => {
      const o = i * 5;
      values.push(`($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}::vector, $${o + 5})`);
      params.push(entityIds.get(m.entity), m.category, m.content, vectorLiteral(vecs[i]), PROVENANCE);
      if (m.superseded_by) superseded.push({ key: m.key, replacement: m.superseded_by });
    });
    const rows = await db.query<{ id: string }>(
      `INSERT INTO memories (entity_id, category, content, embedding, provenance)
       VALUES ${values.join(",")} RETURNING id`,
      params,
    );
    rows.forEach((row, i) => {
      keyToUuid.set(batch[i].key, row.id);
      uuidToKey.set(row.id, batch[i].key);
    });
    if (start % (BATCH * 25) === 0) {
      console.log(`seeded ${start + batch.length}/${corpus.memories.length}`);
    }
  }
  // Index deferral: incremental HNSW maintenance over 1M inserts is infeasible
  // (10-40h). Seed without it, then one bulk build. shortcut: default
  // maintenance_work_mem, since /dev/shm is 64MB and caps the parallel build.
  const idxT0 = performance.now();
  await db.query("CREATE INDEX memories_hnsw ON memories USING hnsw (embedding vector_cosine_ops)");
  console.log(`built HNSW index in ${((performance.now() - idxT0) / 1000).toFixed(0)}s`);
  for (let start = 0; start < corpus.edges.length; start += EDGE_BATCH) {
    const batch = corpus.edges.slice(start, start + EDGE_BATCH);
    const values: string[] = [];
    const params: unknown[] = [];
    batch.forEach((e, i) => {
      values.push(`($${i * 2 + 1}, $${i * 2 + 2}, 'related')`);
      params.push(keyToUuid.get(e.from), keyToUuid.get(e.to));
    });
    await db.query(
      `INSERT INTO memory_edges (from_id, to_memory_id, kind)
       VALUES ${values.join(",")}
       ON CONFLICT (from_id, to_memory_id) WHERE kind = 'related' DO NOTHING`,
      params,
    );
  }
  // Single-pass inserts above keep the batch shape simple. Flip supersession after.
  for (const s of superseded) {
    await db.query(
      "UPDATE memories SET status = 'superseded', superseded_by = $1 WHERE id = $2",
      [keyToUuid.get(s.replacement), keyToUuid.get(s.key)],
    );
  }
  const seedSeconds = (performance.now() - t0) / 1000;
  console.log(
    `seeded ${corpus.memories.length} memories, ${corpus.edges.length} edges, ` +
    `${superseded.length} superseded in ${seedSeconds.toFixed(0)}s ` +
    `(${(corpus.memories.length / seedSeconds).toFixed(0)} memories/s)`,
  );

  // ---- query phase: full pipeline (vector + FTS + judge + link traversal) ----
  let judgeCalls = 0;
  const countedRerank: Reranker = async (input) => {
    judgeCalls += 1;
    try { return await withRetry(() => rerank(input), 3, 5000); } catch (e) { failures.rerank++; throw e; }
  };
  const supersededKeys = new Set(superseded.map((s) => s.key));
  const leakSet = new Set<string>();
  const mss: number[] = [];
  const recalls: number[] = [];
  const precisions: number[] = [];
  const noises: number[] = [];
  const t1 = performance.now();
  for (const q of corpus.queries) {
    const qt0 = performance.now();
    const hits = await recall(
      { db, embed: countedEmbed, rerank: countedRerank, minScore, weights },
      { query: q.query, entity: q.entity, limit: K },
    );
    mss.push(performance.now() - qt0);
    const top = hits.slice(0, K).map((h) => uuidToKey.get(h.id) ?? h.id);
    recalls.push(recallAtK(q.relevant, top, K));
    precisions.push(precisionInTopK(q.relevant, top, K));
    noises.push(noiseRate(q.noise, top, K));
    for (const id of top) if (supersededKeys.has(id)) leakSet.add(id);
  }
  const querySeconds = (performance.now() - t1) / 1000;

  console.log("");
  console.log(`scale=${corpus.memories.length} seed=${scaleSeed} queries=${corpus.queries.length} k=${K}`);
  console.log(`recall@${K} ${mean(recalls).toFixed(3)}  precision@${K} ${mean(precisions).toFixed(3)}  noise ${mean(noises).toFixed(3)}`);
  console.log(`p50 ${percentile(mss, 50).toFixed(0)}ms  p95 ${percentile(mss, 95).toFixed(0)}ms`);
  console.log(`judge ${judgeCalls} calls in ${querySeconds.toFixed(0)}s = ${(judgeCalls / querySeconds).toFixed(2)}/s`);
  console.log(`embed ${corpus.memories.length} in ${seedSeconds.toFixed(0)}s = ${(corpus.memories.length / seedSeconds).toFixed(0)}/s`);
  console.log(`pinned: embeddings=${embeddingModel} dim=${embeddingDim} decision=${decisionEndpoint}` +
    ` minScore=${minScore} weights=${weights.join(",")}` +
    (env.KOSHA_JUDGE_MODEL ? ` judge=${env.KOSHA_JUDGE_MODEL}` : "") +
    (env.KOSHA_LLM_MODEL ? ` llm=${env.KOSHA_LLM_MODEL}` : ""));
  if (failures.embed || failures.rerank) {
    console.log(`DEGRADED: embed=${failures.embed} rerank=${failures.rerank} — numbers below are not trustworthy`);
    process.exitCode = 1; // a tmux run must not pass silently on a degraded bench
  }
  console.log("no target gate at scale: targets are fixture-derived, these are honest reported numbers");

  mkdirSync("bench-results", { recursive: true });
  writeFileSync("bench-results/scale-latest.json", JSON.stringify({
    timestamp: new Date().toISOString(),
    scale: {
      memories: corpus.memories.length, entities: corpus.entities.length,
      edges: corpus.edges.length, queries: corpus.queries.length, seed: scaleSeed,
    },
    models: {
      embeddings: embeddingModel, dim: embeddingDim, decisionEndpoint,
      judge: env.KOSHA_JUDGE_MODEL ?? null, llm: env.KOSHA_LLM_MODEL ?? null,
    },
    k: K,
    knobs: { minScore, weights },
    timings: {
      seedSeconds: Number(seedSeconds.toFixed(1)),
      querySeconds: Number(querySeconds.toFixed(1)),
      embedPerSec: Number((corpus.memories.length / seedSeconds).toFixed(1)),
      judgeCalls,
      judgePerSec: Number((judgeCalls / querySeconds).toFixed(2)),
    },
    metrics: {
      recallAtK: mean(recalls),
      precisionInTopK: mean(precisions),
      noiseRate: mean(noises),
      p50Ms: percentile(mss, 50),
      p95Ms: percentile(mss, 95),
    },
    failures,
    supersededLeaks: [...leakSet],
  }, null, 2));

  await db.close();
  if (leakSet.size > 0) {
    throw new Error(`superseded memories leaked into results: ${[...leakSet].join(",")}`);
  }
  console.log("scale bench complete");
}

if (import.meta.url === `file://${process.argv[1]}`) void main();