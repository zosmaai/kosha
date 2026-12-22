/**
 * A3 bench — retrieval ablation on the synthetic corpus
 * (tests/fixtures/bench-corpus.json, fictional company).
 *
 * Arms are ablations of the FULL pipeline ("full minus X") — fts-only and
 * vector-only keep the judge; never compare them against the no-judge arm:
 *   full        vector + FTS + judge rerank
 *   no-judge    vector + FTS
 *   fts-only    FTS (embed stub throws; recall degrades to FTS — src/recall.ts)
 *   vector-only vector (db stub returns [] for FTS queries)
 *
 * SAFETY: never points at the live DB. Requires KOSHA_BENCH_DSN (a database
 * the bench owns and truncates): the name must contain "bench" and every
 * existing memory must carry the bench provenance marker — checked before
 * any DDL runs.
 * Env: KOSHA_BENCH_DSN, KOSHA_ENDPOINT, KOSHA_EMBEDDING_MODEL,
 * KOSHA_EMBEDDING_DIM required; KOSHA_DECISION_ENDPOINT required (rerank
 * arms; base includes /v1 — decide() posts <base>/systemone); KOSHA_LLM_MODEL
 * and KOSHA_JUDGE_MODEL recorded in results when present.
 *
 * Usage: npm run bench   (seeds, runs, prints report, writes bench-results/latest.json)
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_RECALL_FUSION_WEIGHTS, DEFAULT_RECALL_MIN_SCORE } from "../src/config";
import { createDb, vectorLiteral, type Db } from "../src/db";
import { createEmbedder, type Embedder } from "../src/embed";
import { createReranker, type Reranker } from "../src/reranker";
import { recall } from "../src/recall";
import type { MemoryHit } from "../src/types";
import { runMigrations } from "./migrate";
import {
  HELD_OUT_FROM,
  mean,
  noiseRate,
  percentile,
  precisionInTopK,
  recallAtK,
  scorePoolByLabel,
  separationPasses,
} from "./bench-metrics";

const K = 5;
// Floors (ZOS-396, 2026-12-22): precision@5 was dropped 2026-12-19 because the
// old rubric was not discriminative (noise scored >= relevant, so minScore
// could not shrink the window) and the fixture's size-1 relevant sets made
// mean precision@5 sit at the non-discriminative ceiling (~0.29); the cap was
// conditional on window length, not structural. Restored after the rubric axis
// moved to knowledge containment and tuning relevant sets grew to >= 2,
// pinned at measured-minus-margin after two consecutive passing runs.
const TARGETS = { recallAtK: 0.8, noiseRate: 0.25, precisionAtK: 0.25 };

interface Corpus {
  entities: { name: string; kind: string; bio: string }[];
  memories: { id: string; entity: string; category: string; content: string; superseded_by: string | null }[];
  edges: { from: string; to: string }[];
  queries: { query: string; entity?: string; relevant: string[]; noise: string[] }[];
}

/** Strips the FTS list so recall returns pure vector order (vector-only arm). */
class StripFtsDb implements Db {
  constructor(private inner: Db) {}
  async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
    if (sql.includes("@@")) return [];
    return this.inner.query<T>(sql, params);
  }
  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return fn(this);
  }
  async close(): Promise<void> {
    return this.inner.close();
  }
}

const brokenEmbed: Embedder = async (): Promise<number[]> => {
  throw new Error("bench: vector signal disabled for this arm");
};

/** Refuse to truncate anything that is not provably bench-owned. */
export async function assertBenchDb(db: Db): Promise<void> {
  const [row] = await db.query<{ name: string }>("SELECT current_database() AS name");
  if (!row.name.includes("bench")) {
    throw new Error(`refusing: "${row.name}" is not a bench-owned database (name must include "bench")`);
  }
  // Fresh bench DB: no tables yet, nothing to truncate — seed() creates bench-owned rows.
  const [tbl] = await db.query<{ reg: string | null }>("SELECT to_regclass('public.memories') AS reg");
  if (!tbl?.reg) return;
  const machines = await db.query<{ machine: string | null }>(
    "SELECT DISTINCT provenance->>'machine' AS machine FROM memories",
  );
  if (machines.some((m) => m.machine !== "bench")) {
    throw new Error(`refusing to truncate "${row.name}": it holds non-bench memories`);
  }
};

async function seed(db: Db, embed: Embedder, corpus: Corpus): Promise<Map<string, string>> {
  // backfilled_files references entities; Postgres refuses TRUNCATE without it.
  // memory_edges references memories (and backfilled_files): truncating those
  // tables fails the FK check unless the edges go too.
  await db.query("TRUNCATE memory_edges, memories, backfilled_files, entities");
  const entityIds = new Map<string, string>();
  for (const e of corpus.entities) {
    const [row] = await db.query<{ id: string }>(
      "INSERT INTO entities (kind, name, bio) VALUES ($1, $2, $3) RETURNING id",
      [e.kind, e.name, e.bio],
    );
    entityIds.set(e.name, row.id);
  }
  const uuidToFixture = new Map<string, string>();
  const provenance = JSON.stringify({
    session_id: null, machine: "bench", cwd: "/bench", model: null, dedup: "run", validation: "run",
  });
  for (const m of corpus.memories.filter((x) => x.superseded_by === null)) {
    const vec = vectorLiteral(await embed(m.content));
    const [row] = await db.query<{ id: string }>(
      `INSERT INTO memories (entity_id, category, content, embedding, provenance)
       VALUES ($1, $2, $3, $4::vector, $5) RETURNING id`,
      [entityIds.get(m.entity), m.category, m.content, vec, provenance],
    );
    uuidToFixture.set(row.id, m.id);
  }
  for (const m of corpus.memories.filter((x) => x.superseded_by !== null)) {
    const vec = vectorLiteral(await embed(m.content));
    const [row] = await db.query<{ id: string }>(
      `INSERT INTO memories (entity_id, category, content, embedding, status, superseded_by, provenance)
       VALUES ($1, $2, $3, $4::vector, 'superseded', (SELECT id FROM memories WHERE content = $5), $6) RETURNING id`,
      [entityIds.get(m.entity), m.category, m.content, vec,
        corpus.memories.find((x) => x.id === m.superseded_by)!.content, provenance],
    );
    uuidToFixture.set(row.id, m.id);
  }
  // uuidToFixture maps uuid → fixture id; edges reference fixture ids, so invert.
  const fixtureToUuid = new Map<string, string>();
  for (const [uuid, fixture] of uuidToFixture) fixtureToUuid.set(fixture, uuid);
  for (const e of corpus.edges) {
    await db.query(
      "INSERT INTO memory_edges (from_id, to_memory_id, kind) VALUES ($1, $2, 'related')",
      [fixtureToUuid.get(e.from), fixtureToUuid.get(e.to)],
    );
  }
  return uuidToFixture;
}

interface ArmSpec { name: string; stripFts?: boolean; noEmbed?: boolean }

interface ArmReport {
  name: string;
  recallAtK: number;
  precisionInTopK: number;
  noiseRate: number;
  p50Ms: number;
  p95Ms: number;
  embedFailures: number;
  rerankFailures: number;
  supersededLeaks: string[];
}

async function main(): Promise<void> {
  const env = process.env;
  const benchDsn = env.KOSHA_BENCH_DSN;
  if (!benchDsn) throw new Error("KOSHA_BENCH_DSN is required (a bench-owned database; never the live DSN)");
  const endpoint = env.KOSHA_ENDPOINT;
  const embeddingModel = env.KOSHA_EMBEDDING_MODEL;
  const embeddingDim = Number(env.KOSHA_EMBEDDING_DIM);
  const decisionEndpoint = env.KOSHA_DECISION_ENDPOINT;
  if (!endpoint) throw new Error("KOSHA_ENDPOINT is required for the bench");
  if (!embeddingModel) throw new Error("KOSHA_EMBEDDING_MODEL is required for the bench");
  if (!decisionEndpoint) throw new Error("KOSHA_DECISION_ENDPOINT is required for the bench");
  if (!Number.isFinite(embeddingDim) || embeddingDim <= 0) throw new Error("KOSHA_EMBEDDING_DIM must be a positive number");
  const minScore = Number(env.KOSHA_RECALL_MIN_SCORE ?? DEFAULT_RECALL_MIN_SCORE);
  if (!Number.isInteger(minScore) || minScore < 0 || minScore > 4) {
    throw new Error("KOSHA_RECALL_MIN_SCORE must be an integer 0-4");
  }
  const weightsRaw = (env.KOSHA_RECALL_FUSION_WEIGHTS ?? DEFAULT_RECALL_FUSION_WEIGHTS.join(",")).split(",").map(Number);
  if (weightsRaw.length !== 2 || !weightsRaw.every((w) => Number.isFinite(w) && w > 0)) {
    throw new Error("KOSHA_RECALL_FUSION_WEIGHTS must be two positive numbers 'vector,fts'");
  }
  const weights = weightsRaw as [number, number];

  const corpus: Corpus = JSON.parse(
    readFileSync(fileURLToPath(new URL("../tests/fixtures/bench-corpus.json", import.meta.url)), "utf8"),
  );
  const supersededIds = new Set(corpus.memories.filter((m) => m.superseded_by !== null).map((m) => m.id));

  const db = createDb(benchDsn);
  // Guard BEFORE any DDL/migrations: a misconfigured DSN must never touch another database.
  await assertBenchDb(db);
  // schema.sql's agent_tokens references "user"(id) — a Better Auth table the app
  // image creates via `auth migrate` before npm run migrate. A bench-owned DB has
  // no auth migrations; the shim satisfies the FK (the bench never uses agent_tokens).
  await db.query('CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY)');
  await runMigrations(db, embeddingDim);
  const embed = createEmbedder({ endpoint, embeddingModel, embeddingDim });
  // 60s matches the production service env; the 10s codebase default covers the
  // ~4s 20-question judge call (the old 3s default aborted it and silently
  // degraded the full arm to RRF order); the bench still pins 60s explicitly.
  const rerank: Reranker = createReranker({ decisionEndpoint, decisionTimeoutMs: Number(env.KOSHA_DECISION_TIMEOUT_MS ?? 60000) });

  // recall() swallows embed/rerank failures (FTS-only / RRF-order fallbacks), so
  // count them per arm: a degraded arm must show in the report, not stay silent.
  const failures = { embed: 0, rerank: 0 };
  const countedEmbed: Embedder = async (text) => {
    try { return await embed(text); } catch (e) { failures.embed++; throw e; }
  };
  const countedRerank: Reranker = async (input) => {
    try { return await rerank(input); } catch (e) { failures.rerank++; throw e; }
  };
  // Probe both endpoints once up front: a dead endpoint would otherwise make
  // every arm quietly degrade while still printing plausible numbers.
  await countedEmbed("endpoint probe");
  await countedRerank({ query: "probe", hits: [{ id: "p", text: "probe memory" }] });

  const uuidToFixture = await seed(db, embed, corpus);
  console.log(`seeded ${corpus.entities.length} entities, ${corpus.memories.length} memories, ${corpus.edges.length} edges, ${corpus.queries.length} queries`);

  // Capture pre-minScore rerank scores per query for the full arm only: the
  // held-out separation gate needs the noise scores minScore would filter out.
  // Defined after seed() so the pre-seed endpoint probe never touches uuidToFixture (TDZ).
  const fullScores = new Map<number, { id: string; score: number }[]>();
  let currentQuery = -1;
  const capturingRerank: Reranker = async (input) => {
    const scored = await countedRerank(input);
    fullScores.set(currentQuery, scored.map((s) => ({ id: uuidToFixture.get(s.id) ?? s.id, score: s.score })));
    return scored;
  };

  const perQueryByArm = new Map<string, { recall: number; precision: number; noise: number; hits: MemoryHit[] }[]>();
  const arms: ArmSpec[] = [
    { name: "full" },
    { name: "no-judge" },
    { name: "fts-only", noEmbed: true },
    { name: "vector-only", stripFts: true },
  ];
  const reports: ArmReport[] = [];
  for (const arm of arms) {
    failures.embed = 0;
    failures.rerank = 0;
    const armDb = arm.stripFts ? new StripFtsDb(db) : db;
    const armEmbed = arm.noEmbed ? brokenEmbed : countedEmbed; // fts-only: throws by design, uncounted
    const armRerank = arm.name === "no-judge" ? undefined : arm.name === "full" ? capturingRerank : countedRerank;
    const perQuery: { q: Corpus["queries"][number]; recall: number; precision: number; noise: number; ms: number; hits: MemoryHit[] }[] = [];
    for (const [qi, q] of corpus.queries.entries()) {
      if (arm.name === "full") {
        currentQuery = qi;
        fullScores.delete(qi);
      }
      const t0 = performance.now();
      const hits = await recall(
        { db: armDb, embed: armEmbed, rerank: armRerank, minScore, weights },
        { query: q.query, entity: q.entity, limit: K },
      );
      const ms = performance.now() - t0;
      const top = hits.slice(0, K).map((h) => uuidToFixture.get(h.id) ?? h.id);
      perQuery.push({
        q,
        recall: recallAtK(q.relevant, top, K),
        precision: precisionInTopK(q.relevant, top, K),
        noise: noiseRate(q.noise, top, K),
        ms,
        hits,
      });
    }
    const leaks = perQuery.flatMap((r) => r.hits.map((h) => uuidToFixture.get(h.id) ?? h.id)).filter((id) => supersededIds.has(id));
    reports.push({
      name: arm.name,
      recallAtK: mean(perQuery.map((r) => r.recall)),
      precisionInTopK: mean(perQuery.map((r) => r.precision)),
      noiseRate: mean(perQuery.map((r) => r.noise)),
      p50Ms: percentile(perQuery.map((r) => r.ms), 50),
      p95Ms: percentile(perQuery.map((r) => r.ms), 95),
      embedFailures: failures.embed,
      rerankFailures: failures.rerank,
      supersededLeaks: [...new Set(leaks)],
    });
    perQueryByArm.set(arm.name, perQuery.map((r) => ({ recall: r.recall, precision: r.precision, noise: r.noise, hits: r.hits })));
  }

  const heldOutPool = scorePoolByLabel(
    corpus.queries.slice(HELD_OUT_FROM).map((q, j) => ({
      relevant: q.relevant,
      noise: q.noise,
      scores: fullScores.get(HELD_OUT_FROM + j) ?? [],
    })),
  );
  const heldOutPasses = separationPasses(heldOutPool);
  const heldOutRelevantMean = mean(heldOutPool.relevant);
  const heldOutNoiseMean = mean(heldOutPool.noise);

  console.log("");
  console.log(`arm          recall@${K}  precision@${K}  noise     p50(ms)  p95(ms)  failures`);
  for (const r of reports) {
    const degraded = r.embedFailures || r.rerankFailures ? ` embed=${r.embedFailures} rerank=${r.rerankFailures} DEGRADED` : "";
    console.log(
      `${r.name.padEnd(12)}${r.recallAtK.toFixed(3).padStart(8)}${r.precisionInTopK.toFixed(3).padStart(13)}` +
      `${r.noiseRate.toFixed(3).padStart(9)}${r.p50Ms.toFixed(0).padStart(9)}${r.p95Ms.toFixed(0).padStart(9)}` +
      (r.supersededLeaks.length ? `  LEAK: ${r.supersededLeaks.join(",")}` : "") + degraded,
    );
  }
  console.log(`targets      >= ${TARGETS.recallAtK}${`>= ${TARGETS.precisionAtK}`.padStart(13)} <= ${TARGETS.noiseRate}`);
  console.log(
    `held-out separation (q${HELD_OUT_FROM + 1}-${corpus.queries.length}, pre-minScore pool): ` +
    (heldOutPool.relevant.length && heldOutPool.noise.length
      ? `relevant ${heldOutRelevantMean.toFixed(3)} (n=${heldOutPool.relevant.length}) ` +
        `vs noise ${heldOutNoiseMean.toFixed(3)} (n=${heldOutPool.noise.length}) — ${heldOutPasses ? "PASS" : "FAIL"}`
      : "unobservable (one side empty) — FAIL"),
  );
  console.log("arms are ablations of full (\"full minus X\"); fts-only/vector-only keep the judge");
  console.log(`pinned: embeddings=${embeddingModel} dim=${embeddingDim} decision=${decisionEndpoint}` +
    ` minScore=${minScore} weights=${weights.join(",")}` +
    (env.KOSHA_JUDGE_MODEL ? ` judge=${env.KOSHA_JUDGE_MODEL}` : "") +
    (env.KOSHA_LLM_MODEL ? ` llm=${env.KOSHA_LLM_MODEL}` : ""));

  console.log("");
  console.log("per-query (full arm; * = held-out; sep = pre-minScore pool means):");
  for (const [i, r] of (perQueryByArm.get("full") ?? []).entries()) {
    const top = r.hits.slice(0, K).map((h) => uuidToFixture.get(h.id) ?? h.id).join(",");
    const q = corpus.queries[i];
    const pool = scorePoolByLabel([{ relevant: q.relevant, noise: q.noise, scores: fullScores.get(i) ?? [] }]);
    const side = (v: number[]) => `${v.length ? mean(v).toFixed(2) : "-"}(${v.length})`;
    console.log(
      `q${String(i + 1).padStart(2, "0")}${i >= HELD_OUT_FROM ? "*" : " "} r=${r.recall.toFixed(3)}` +
      ` p=${r.precision.toFixed(3)} n=${r.noise.toFixed(3)} sep rel=${side(pool.relevant)}` +
      ` noise=${side(pool.noise)} top=${top || "-"}`,
    );
  }

  mkdirSync("bench-results", { recursive: true });
  writeFileSync("bench-results/latest.json", JSON.stringify({
    timestamp: new Date().toISOString(),
    models: {
      embeddings: embeddingModel,
      dim: embeddingDim,
      decisionEndpoint,
      judge: env.KOSHA_JUDGE_MODEL ?? null,
      llm: env.KOSHA_LLM_MODEL ?? null,
    },
    k: K,
    edges: corpus.edges.length,
    knobs: { minScore, weights },
    targets: TARGETS,
    separation: {
      heldOutFrom: HELD_OUT_FROM,
      relevantMean: heldOutRelevantMean,
      noiseMean: heldOutNoiseMean,
      relevantN: heldOutPool.relevant.length,
      noiseN: heldOutPool.noise.length,
      passes: heldOutPasses,
    },
    arms: reports,
  }, null, 2));

  await db.close();
  const leaks = reports.flatMap((r) => r.supersededLeaks);
  if (leaks.length) throw new Error(`superseded memories leaked into results: ${leaks.join(",")}`);
  const fullReport = reports.find((r) => r.name === "full")!;
  const gateMisses = [
    fullReport.recallAtK < TARGETS.recallAtK ? `recall@${K} ${fullReport.recallAtK.toFixed(3)} < ${TARGETS.recallAtK}` : null,
    fullReport.noiseRate > TARGETS.noiseRate ? `noise ${fullReport.noiseRate.toFixed(3)} > ${TARGETS.noiseRate}` : null,
    fullReport.precisionInTopK < TARGETS.precisionAtK ? `precision@${K} ${fullReport.precisionInTopK.toFixed(3)} < ${TARGETS.precisionAtK}` : null,
    !heldOutPasses
      ? heldOutPool.relevant.length === 0 || heldOutPool.noise.length === 0
        ? "held-out separation unobservable (one side empty)"
        : `held-out separation ${heldOutRelevantMean.toFixed(3)} <= ${heldOutNoiseMean.toFixed(3)}`
      : null,
  ].filter((miss): miss is string => miss !== null);
  if (gateMisses.length > 0) {
    console.error(`bench GATE FAILED (full arm): ${gateMisses.join("; ")}`);
    process.exitCode = 1;
  }
  console.log(gateMisses.length === 0 ? "bench complete — full arm meets targets" : "bench complete");
}

if (import.meta.url === `file://${process.argv[1]}`) void main();