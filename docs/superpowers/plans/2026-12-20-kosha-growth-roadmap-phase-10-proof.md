# Kosha Growth Roadmap — Phase 10: Proof (F1 scale test + F2 publish) — Implementation Plan

> **For agentic workers:** Use the executing-plans sub-skill to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove kosha retrieval quality at company scale. F1 (ZOS-390): a committed synthetic generator seeds 1M memories with link edges on devserver. It reports recall@k, p50/p95 latency, and judge throughput. F2 (ZOS-391): publish the ablation and scale numbers in README with a reproducible runner spec.

**Architecture:** Additive scripts and docs only, with no runtime behavior changes. A pure deterministic generator (`scripts/scale-gen.ts`) builds a Harborline synthetic corpus of entities, memories, related edges, and labeled queries. A runner (`scripts/bench-scale.ts`) seeds it into the bench-owned database behind the same safety guard as `scripts/bench.ts`. Then it measures the full recall pipeline: vector, FTS, judge, and link traversal. The 1M run is a manual devserver operation that takes hours and runs under tmux, never in CI. F2 writes the numbers into README plus a method doc (`docs/bench.md`).

**Tech Stack:** TypeScript (Node ≥24), tsx, vitest, Postgres + pgvector, self-hosted devserver runner.

**Roadmap:** `docs/superpowers/roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md`

**Phase:** Phase 10: Proof (F1 ZOS-390, F2 ZOS-391). The parent launch-gate ticket is ZOS-395. Phase 11 (Launch: G1/G2/G3) is out of scope. It depends on F2 and needs its own plan. ZOS-396 (reranker) and ZOS-397 (capture latency) are off-roadmap backlog, also out of scope.

---

## Ground truth established during planning (verified 2026-12-20 against the repo)

- **Worktree:** `../kosha-phase-10-proof` on branch `phase-10-proof`, cut from `main` @ `5171967` (clean). This plan doc lives in it. One branch and one PR for the whole phase, F1 then F2. Both tickets close together.
- **Bench harness exists and is proven:** `scripts/bench.ts` (`npm run bench`) seeds `tests/fixtures/bench-corpus.json` (fictional company Harborline) into a bench-owned DB. It runs 4 ablation arms. It gates on recall@5 ≥ 0.8 and noise ≤ 0.25, and writes `bench-results/latest.json`. CI is `.github/workflows/bench.yml` on the self-hosted devserver runner. Triggers are push-to-main + workflow_dispatch ONLY (public-repo RCE policy). Do NOT add pull_request triggers anywhere.
- **Safety guard:** `assertBenchDb()` in `scripts/bench.ts` refuses any DSN whose database name lacks "bench". It also refuses any DB holding non-bench memories (provenance marker `machine: "bench"`). This plan exports it and reuses it. The scale runner must never point at a live database.
- **Bench database on devserver:** `kosha_bench` inside the `company-brain-db` container (created in Phase 1, Task 6 Step 1c). It is scratch space: the bench truncates it on every run. The live `brain` database and the `kosha-web.service` working directory on devserver must not be touched.
- **Pinned model set (repo invariant: never assume, probe first):** embeddings `embeddinggemma-2` dim 768 at the cachyos llama-swap endpoint (owner-confirmed pin, Phase 1 ground truth). The decision/judge endpoint is the drex service. `decide()` posts `<base>/systemone`, so the base MUST include `/v1`. Probe `curl -s <endpoint>/v1/models` before every run and record the served ids. If the decision endpoint refuses, check `drex.service` on cachyos before touching anything else (~/AGENTS.md).
- **Host facts** (devserver SSH user `zosma`, containers, endpoints, secrets locations): read `~/CONTEXT.md` and `~/AGENTS.md`. This plan deliberately does not duplicate them. Never write secret values into any committed file, log, or chat.
- **Gates before any merge:** `npm test` (root vitest + web via workspace), `npm run typecheck` (root + web), `npm run bench` (real numbers: devserver only).
- **Link paths:** recall traverses `memory_edges` kind `related` (undirected, canonical order — see `src/recall.ts` fetchLinked/resolveChains and `src/edges.ts`). The generator emits the same edge shape. So the 1M numbers cover link paths, as the spec states.
- **Claim wording (locked, ZOS-395):** "retrieval quality proven by ablation + scale" — NOT "best in class" (no outside baseline yet, that is optional future work).
- **Privacy:** everything in this phase is synthetic (fictional Harborline). Real-corpus examples stay local, never committed (A1 precedent).
- **`bench-results/` is gitignored:** run outputs stay on devserver/local disk. The committed deliverables are the README numbers and `docs/bench.md` (method). Numbers are transcribed from the run output, never invented.

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `scripts/scale-gen.ts` | Create | Pure deterministic corpus generator (entities, memories, related edges, labeled queries), no DB or IO |
| `tests/scale-gen.test.ts` | Create | Generator self-checks: determinism, counts, edge/query label integrity, superseded fraction |
| `scripts/bench-scale.ts` | Create | F1 runner. Seeds the corpus with batched inserts and concurrent embedding. Runs full-pipeline queries. Reports recall@5, p50, p95, judge throughput. Writes `bench-results/scale-latest.json` |
| `scripts/bench.ts` | Change | Export `assertBenchDb` (one keyword) so the scale runner reuses the safety guard |
| `package.json` | Change | Add `"bench:scale": "tsx scripts/bench-scale.ts"` |
| devserver scratch clone | Create (ops) | `~/code/pi-packages/kosha-phase-10-proof` clone of the branch plus `npm ci`, never the service checkout |
| `docs/bench.md` | Create | F2 runner spec: method, pinned ids, env, commands, metrics definitions |
| `README.md` | Change | F2: new `## Benchmarks` section with ablation + scale numbers and the locked claim wording |

Task order rationale: generator first (pure, testable, no infra). Runner next (it reuses the proven bench guard). Devserver smoke at N=2000 comes before the expensive 1M run. The 1M run produces the numbers F2 publishes. README and runner spec come last. Gates and PR close the phase.

**Not in CI, deliberately:** `bench:scale` is a manual devserver operation (hours at 1M, DB scratch space, tailnet endpoints). Do not add it to `bench.yml`. The ablation bench CI job stays as-is.

---

### Task 1: Baseline on the phase branch

**Files:** none (verification only). The worktree and branch already exist. This plan doc is committed here.

- [ ] **Step 1: Confirm the worktree state**

```bash
cd /home/arjun/code/pi-packages/kosha-phase-10-proof
git log --oneline -1        # expect 5171967 Merge pull request #19 ...
git status --short          # expect only the plan doc (untracked) until Step 3
```

- [ ] **Step 2: Run the gates on the untouched tree**

```bash
npm ci   # the worktree shares no node_modules with the main clone
npm test && npm run typecheck
```

Expected: all tests pass (root vitest + web workspace), tsc clean. Record the test counts printed. Phase 9 baseline was 387 root + 136 web. Note the actual numbers here. They are the regression baseline for this phase.

- [ ] **Step 3: Commit the plan doc**

```bash
git add docs/superpowers/plans/2026-12-20-kosha-growth-roadmap-phase-10-proof.md
git commit -m "docs: phase 10 proof implementation plan (ZOS-390, ZOS-391)"
```

---

### Task 2: Scale corpus generator (pure) + self-check tests

**Files:**
- Create: `scripts/scale-gen.ts`
- Test: `tests/scale-gen.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/scale-gen.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { generateScaleCorpus } from "../scripts/scale-gen";

const OPTS = { memories: 480, queries: 24, seed: 42 };

describe("scale-gen", () => {
  it("is deterministic for the same seed", () => {
    expect(generateScaleCorpus(OPTS)).toEqual(generateScaleCorpus(OPTS));
  });

  it("differs for a different seed", () => {
    const a = generateScaleCorpus({ ...OPTS, seed: 1 });
    const b = generateScaleCorpus({ ...OPTS, seed: 2 });
    expect(a.memories.map((m) => m.content)).not.toEqual(b.memories.map((m) => m.content));
  });

  it("produces the requested counts with unique keys and entity names", () => {
    const c = generateScaleCorpus(OPTS);
    expect(c.memories).toHaveLength(480);
    expect(c.queries).toHaveLength(24);
    expect(new Set(c.memories.map((m) => m.key)).size).toBe(480);
    expect(new Set(c.entities.map((e) => e.name)).size).toBe(c.entities.length);
    expect(c.entities.length).toBeGreaterThanOrEqual(8);
  });

  it("keeps edges canonical, deduped, and referencing real memories", () => {
    const c = generateScaleCorpus(OPTS);
    const keys = new Set(c.memories.map((m) => m.key));
    expect(c.edges.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    for (const e of c.edges) {
      expect(keys.has(e.from)).toBe(true);
      expect(keys.has(e.to)).toBe(true);
      expect(e.from < e.to).toBe(true);
      const pair = `${e.from}>${e.to}`;
      expect(seen.has(pair)).toBe(false);
      seen.add(pair);
    }
  });

  it("labels queries with real, disjoint relevant and noise keys", () => {
    const c = generateScaleCorpus(OPTS);
    const entityNames = new Set(c.entities.map((e) => e.name));
    const byKey = new Set(c.memories.map((m) => m.key));
    const keyToEntity = new Map(c.memories.map((m) => [m.key, m.entity]));
    let scoped = 0;
    for (const q of c.queries) {
      expect(q.relevant.length).toBeGreaterThan(0);
      for (const k of q.relevant) expect(byKey.has(k)).toBe(true);
      for (const k of q.noise) {
        expect(byKey.has(k)).toBe(true);
        expect(q.relevant).not.toContain(k);
      }
      if (q.entity) {
        scoped += 1;
        expect(entityNames.has(q.entity)).toBe(true);
        // A scoped relevant label must live under the query's entity filter,
        // or the filter hides it and recall is capped by construction.
        for (const k of q.relevant) expect(keyToEntity.get(k)).toBe(q.entity);
      }
    }
    expect(scoped).toBeGreaterThan(0); // half the queries are entity-scoped
  });

  it("marks a small superseded fraction with valid replacements", () => {
    const c = generateScaleCorpus(OPTS);
    const sup = c.memories.filter((m) => m.superseded_by !== null);
    const keys = new Set(c.memories.map((m) => m.key));
    expect(sup.length).toBeGreaterThan(0);
    expect(sup.length / c.memories.length).toBeLessThan(0.1);
    for (const m of sup) expect(keys.has(m.superseded_by as string)).toBe(true);
  });

  it("rejects invalid options", () => {
    expect(() => generateScaleCorpus({ memories: 0, queries: 1, seed: 1 })).toThrow();
    expect(() => generateScaleCorpus({ memories: 99, queries: 1, seed: 1 })).toThrow();
    expect(() => generateScaleCorpus({ memories: 100, queries: 0, seed: 1 })).toThrow();
    expect(() => generateScaleCorpus({ memories: 100, queries: 1, seed: 1.5 })).toThrow();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/scale-gen.test.ts`
Expected: FAIL, cannot import `generateScaleCorpus` from `../scripts/scale-gen` (module does not exist).

- [ ] **Step 3: Write the generator**

Create `scripts/scale-gen.ts`:

```ts
/**
 * F1 scale corpus generator. Deterministic synthetic corpus for the 1M scale
 * bench (roadmap Phase 10 / ZOS-390). Pure: no DB, no network, no I/O.
 * Same options produce a deep-equal corpus (mulberry32 seeded).
 *
 * Design: memories belong to topic clusters (a fixed pool of company-memory
 * topics). A query paraphrases one cluster's topic. Relevant labels are a
 * sample of that cluster's memories. Noise labels are same-entity memories
 * from other clusters. About 2% of memories are superseded (scale leak
 * check). Link edges join consecutive memories within a cluster (canonical
 * order). That is the same related-edge shape production emits
 * (src/edges.ts), so link paths are exercised at 1M. Fictional company
 * "Harborline", same as tests/fixtures/bench-corpus.json. Synthetic only,
 * never real corpus data.
 */

export interface ScaleEntity { name: string; kind: "human" | "agent"; bio: string }

export interface ScaleMemory {
  key: string;
  entity: string;
  category: "fact" | "lesson" | "howto";
  content: string;
  /** key of the memory that replaced this one, null while active */
  superseded_by: string | null;
}

export interface ScaleEdge { from: string; to: string }

export interface ScaleQuery { query: string; entity?: string; relevant: string[]; noise: string[] }

export interface ScaleCorpus {
  entities: ScaleEntity[];
  memories: ScaleMemory[];
  edges: ScaleEdge[];
  queries: ScaleQuery[];
}

export interface ScaleGenOptions {
  memories: number;
  queries: number;
  seed: number;
}

const COMPANY = "Harborline";

const TOPICS = [
  "deploy freeze", "staging deploy window", "canary wait", "backup retention",
  "restore drill", "incident review", "on-call rotation", "escalation policy",
  "pricing page", "roadmap priorities", "customer survey", "auth migration",
  "portal beta", "enterprise deals", "kubernetes version", "namespace template",
  "api rate limit", "api key rotation", "database cluster", "headquarters move",
  "hiring plan", "budget cycle", "vendor renewal", "compliance audit",
] as const;

const DETAILS = [
  "confirmed in the last quarterly review",
  "changed after the March incident",
  "tracked in the engineering handbook",
  "agreed with the SRE team",
  "updated during the portal revamp",
  "recorded in the runbook",
  "raised by the on-call lead",
  "approved in the budget cycle",
  "flagged by the compliance audit",
  "revised after the restore drill",
  "scoped during the roadmap review",
  "signed off by the platform team",
] as const;

const SCOPES = [
  "company-wide", "for the core platform", "in the pilot group", "for one product line",
  "for the data team", "for the security team", "for the mobile app", "across all regions",
] as const;

const FIRST_NAMES = [
  "maya", "jonas", "lin", "priya", "tomas", "ada", "rui", "noor", "felix", "ida",
  "marco", "sena", "dev", "ana", "kai", "rosa", "nils", "zoe", "omar", "vetle",
] as const;

const LAST_NAMES = [
  "brock", "dal", "okafor", "pereira", "quinn", "rivere", "sand", "torres",
  "uly", "veen", "wood", "xu", "yilmaz", "zhang", "akers",
] as const;

const AGENT_NAMES = ["oncall-bot", "deploy-bot", "docs-bot", "security-bot", "budget-bot"] as const;

const CATEGORIES = ["fact", "lesson", "howto"] as const;

const QUERY_TEMPLATES = [
  (topic: string) => `What is the current state of ${COMPANY}'s ${topic}?`,
  (topic: string) => `How does ${COMPANY} handle ${topic}?`,
  (topic: string) => `When was ${COMPANY}'s ${topic} last reviewed?`,
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, xs: readonly T[]): T {
  return xs[Math.floor(rng() * xs.length)];
}

/** n distinct members of xs in rng order (n <= xs.length). */
function sample<T>(rng: () => number, xs: readonly T[], n: number): T[] {
  const pool = [...xs];
  const out: T[] = [];
  for (let i = 0; i < n && pool.length > 0; i += 1) {
    out.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
  }
  return out;
}

/** Zero-padded so lexicographic order equals generation order (canonical edges). */
function key(i: number): string {
  return `m${String(i + 1).padStart(7, "0")}`;
}

function contentFor(
  category: (typeof CATEGORIES)[number],
  topic: string,
  detail: string,
  scope: string,
  clause: string,
  serial: string,
): string {
  switch (category) {
    case "fact":
      return `${COMPANY}'s ${topic} ${scope}: ${detail}, ${clause} (ref ${serial}).`;
    case "lesson":
      return `The ${topic} lesson ${scope}: ${detail}, ${clause} (ref ${serial}).`;
    case "howto":
      return `For ${topic} ${scope}, ${detail}, ${clause} (ref ${serial}).`;
  }
}

export function generateScaleCorpus(opts: ScaleGenOptions): ScaleCorpus {
  if (!Number.isInteger(opts.memories) || opts.memories < 100) {
    throw new Error(`scale-gen: memories must be an integer >= 100, got ${opts.memories}`);
  }
  if (!Number.isInteger(opts.queries) || opts.queries < 1) {
    throw new Error(`scale-gen: queries must be an integer >= 1, got ${opts.queries}`);
  }
  if (!Number.isInteger(opts.seed)) {
    throw new Error(`scale-gen: seed must be an integer, got ${opts.seed}`);
  }
  const rng = mulberry32(opts.seed);
  const n = opts.memories;
  const clusterCount = TOPICS.length;

  // Entities: humans fill FIRST_NAMES x LAST_NAMES uniquely (20 x 15 = 300).
  // A handful of agents lead the list. entityCount scales with n (1M -> 200).
  const entityCount = Math.max(8, Math.ceil(n / 5000));
  const agentCount = Math.min(AGENT_NAMES.length, Math.max(1, Math.floor(entityCount / 50)));
  // Human names come from FIRST_NAMES x LAST_NAMES. Above that the UNIQUE
  // constraint on entities.name breaks, so fail loudly instead of mid-seed.
  const namePool = FIRST_NAMES.length * LAST_NAMES.length;
  if (entityCount - agentCount > namePool) {
    throw new Error(
      `scale-gen: needs ${entityCount - agentCount} human entities but only ${namePool} unique names exist; ` +
      `raise memories no higher than ~${(namePool + agentCount) * 5000} or add names`,
    );
  }
  const entities: ScaleEntity[] = [];
  for (let i = 0; i < agentCount; i += 1) {
    entities.push({ name: AGENT_NAMES[i], kind: "agent", bio: `agent at ${COMPANY}` });
  }
  for (let i = 0; i < entityCount - agentCount; i += 1) {
    entities.push({
      name: `${FIRST_NAMES[i % FIRST_NAMES.length]}.${LAST_NAMES[Math.floor(i / FIRST_NAMES.length) % LAST_NAMES.length]}`,
      kind: "human",
      bio: `engineer at ${COMPANY}`,
    });
  }

  const memories: ScaleMemory[] = [];
  for (let i = 0; i < n; i += 1) {
    const topic = TOPICS[i % clusterCount];
    const detail = pick(rng, DETAILS);
    const scope = pick(rng, SCOPES);
    const category = CATEGORIES[i % CATEGORIES.length];
    // A unique clause per memory. A bare serial is not a fact, so vector and
    // FTS tie on near-identical text and recall collapses toward 0 at 1M.
    const clause = `since ${2021 + (i % 5)}-${String((i % 12) + 1).padStart(2, "0")}, affecting ${1 + (i % 40)} services`;
    const replacement = i + clusterCount < n ? key(i + clusterCount) : null;
    memories.push({
      key: key(i),
      entity: entities[i % entities.length].name,
      category,
      content: contentFor(category, topic, detail, scope, clause, String(i + 1)),
      superseded_by: rng() < 0.02 ? replacement : null,
    });
  }

  // Links: consecutive memories within a cluster, canonical order, one row
  // per unordered pair (mirrors src/edges.ts related-edge semantics).
  const edges: ScaleEdge[] = [];
  for (let i = 0; i + clusterCount < n; i += 1) {
    edges.push({ from: key(i), to: key(i + clusterCount) });
  }

  const byEntity = new Map<string, string[]>();
  for (const m of memories) {
    const list = byEntity.get(m.entity);
    if (list) list.push(m.key);
    else byEntity.set(m.entity, [m.key]);
  }
  const clusterOf = (k: string): number => (parseInt(k.slice(1), 10) - 1) % clusterCount;

  // Queries: clusters round-robin. Every second query is entity-scoped. A
  // scoped query picks its entity from the cluster's members first, then takes
  // relevant labels from that entity's members only, so the entity filter can
  // never hide a relevant label. Unscoped queries also get noise labels, so
  // noiseRate is not diluted by empty noise lists.
  const queries: ScaleQuery[] = [];
  for (let q = 0; q < opts.queries; q += 1) {
    const c = q % clusterCount;
    const members: { k: string; e: string }[] = [];
    for (let i = c; i < n; i += clusterCount) {
      members.push({ k: key(i), e: entities[i % entities.length].name });
    }
    const scoped = q % 2 === 0;
    let entity: string | undefined;
    let relevantPool = members;
    if (scoped) {
      const entitySet = [...new Set(members.map((m) => m.e))];
      entity = pick(rng, entitySet);
      relevantPool = members.filter((m) => m.e === entity);
    }
    const picked = sample(rng, relevantPool, Math.min(3, relevantPool.length));
    const relevant = picked.map((m) => m.k);
    const relevantSet = new Set(relevant);
    let noise: string[] = [];
    if (entity) {
      const candidates = (byEntity.get(entity) ?? []).filter(
        (k) => clusterOf(k) !== c && !relevantSet.has(k),
      );
      noise = sample(rng, candidates, Math.min(5, candidates.length));
      if (noise.length < 5) {
        const taken = new Set([...relevant, ...noise]);
        const global = memories.map((m) => m.key).filter((k) => !taken.has(k) && clusterOf(k) !== c);
        noise = [...noise, ...sample(rng, global, 5 - noise.length)];
      }
    } else {
      const global = memories.map((m) => m.key).filter((k) => !relevantSet.has(k) && clusterOf(k) !== c);
      noise = sample(rng, global, Math.min(5, global.length));
    }
    queries.push({
      query: QUERY_TEMPLATES[q % QUERY_TEMPLATES.length](TOPICS[c]),
      entity,
      relevant,
      noise,
    });
  }

  return { entities, memories, edges, queries };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/scale-gen.test.ts`
Expected: 7 tests PASS. If the superseded-fraction test fails with `sup.length === 0` (astronomically unlikely at seed 42, n=480, P ≈ 0.98^480), do not weaken the assertion. Pick a different seed in the test only, and record the change as a deviation.

- [ ] **Step 5: Typecheck and full suite**

Run: `npm run typecheck && npm test`
Expected: tsc clean, all tests pass (baseline counts from Task 1 + 7 new).

- [ ] **Step 6: Commit**

```bash
git add scripts/scale-gen.ts tests/scale-gen.test.ts
git commit -m "feat: deterministic scale corpus generator with link edges (ZOS-390)"
```

---

### Task 3: Scale bench runner

**Files:**
- Create: `scripts/bench-scale.ts`
- Change: `scripts/bench.ts` (export `assertBenchDb`)
- Change: `package.json` (add `bench:scale` script)

- [ ] **Step 1: Export the bench safety guard**

In `scripts/bench.ts`, change the declaration line (nothing else in the file):

```ts
// from:
async function assertBenchDb(db: Db): Promise<void> {
// to:
export async function assertBenchDb(db: Db): Promise<void> {
```

- [ ] **Step 2: Add the npm script**

In `package.json`, inside `"scripts"`, immediately after the `"bench"` line:

```json
    "bench:scale": "tsx scripts/bench-scale.ts",
```

- [ ] **Step 3: Write the runner**

Create `scripts/bench-scale.ts`:

```ts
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
 * KOSHA_SCALE_QUERIES (default 64, 1-10000), KOSHA_SCALE_SEED (default 42,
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
  await runMigrations(db, embeddingDim);
  // Same reset as scripts/bench.ts seed(). Without it a second run dies on the
  // entities.name UNIQUE constraint and stale rows survive. backfilled_files
  // references entities, so it must go too (Postgres FK rule).
  await db.query("TRUNCATE memory_edges, memories, backfilled_files, entities");
  const embed = createEmbedder({ endpoint, embeddingModel, embeddingDim });
  const rerank: Reranker = createReranker({
    decisionEndpoint,
    decisionTimeoutMs: Number(env.KOSHA_DECISION_TIMEOUT_MS ?? 60000),
  });

  const failures = { embed: 0, rerank: 0 };
  const countedEmbed: Embedder = async (text) => {
    try { return await embed(text); } catch (e) { failures.embed++; throw e; }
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
  for (let start = 0; start < corpus.edges.length; start += EDGE_BATCH) {
    const batch = corpus.edges.slice(start, start + EDGE_BATCH);
    const values: string[] = [];
    const params: unknown[] = [];
    batch.forEach((e, i) => {
      values.push(`($${i * 2 + 1}, $${i * 2 + 2})`);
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
    try { return await rerank(input); } catch (e) { failures.rerank++; throw e; }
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
```

- [ ] **Step 4: Typecheck and full suite**

Run: `npm run typecheck && npm test`
Expected: tsc clean, all tests pass (no behavior change to existing code, only an `export` keyword and a new file).

- [ ] **Step 5: Guard checks (no DB needed)**

```bash
KOSHA_BENCH_DSN='' npm run bench:scale
# Expected: clear error "KOSHA_BENCH_DSN is needed (a bench-owned database, never the live DSN)".
```

The real live-DB refusal happens on devserver in Task 4 Step 5. Confirm `bench-results/` stays ignored: `git status --short` must not list it after any run.

- [ ] **Step 6: Commit**

```bash
git add scripts/bench-scale.ts scripts/bench.ts package.json
git commit -m "feat: 1M scale bench runner (ZOS-390)"
```

---

### Task 4: Devserver prep + smoke run (N=2000)

**Files:** none in the repo (ops only). Fixes found here go through TDD back into the Task 2/3 files.

- [ ] **Step 1: Push the branch**

```bash
cd /home/arjun/code/pi-packages/kosha-phase-10-proof
git push -u origin phase-10-proof
```

- [ ] **Step 2: Scratch clone on devserver (never the service checkout)**

```bash
ssh zosma@devserver 'cd ~/code/pi-packages && git clone -b phase-10-proof --depth 1 https://github.com/zosmaai/kosha kosha-phase-10-proof && cd kosha-phase-10-proof && npm ci'
```

Expected: clone and `npm ci` succeed. Do not touch any other checkout on devserver (the live `kosha-web.service` runs from one).

- [ ] **Step 3: Preflight — disk, bench DB, endpoints**

```bash
# a) Disk headroom for 1M rows + HNSW + FTS (~10-15 GB estimate plus margin):
ssh zosma@devserver 'df -h /var/lib/docker | tail -1'
#    If free space is under 25 GB: STOP and report to the owner before seeding.

# b) Bench database exists (created in Phase 1, idempotent):
ssh zosma@devserver "docker exec company-brain-db psql -U brain -tAc \"select 1 from pg_database where datname='kosha_bench'\" | grep -q 1 || docker exec company-brain-db createdb -U brain kosha_bench"

# c) DSN pieces: password from the container env, port from docker port.
#    Values stay on devserver / in the run shell only, never committed or logged.
ssh zosma@devserver 'docker inspect company-brain-db --format "{{range .Config.Env}}{{println .}}{{end}}" | grep POSTGRES_PASSWORD'
ssh zosma@devserver 'docker port company-brain-db'

# d) Probe the embedding endpoint and pin the served id (never assume):
curl -s http://100.73.184.79:8001/v1/models | python3 -c 'import json,sys; print([m["id"] for m in json.load(sys.stdin)["data"]])'
#    Phase 1 pin: embeddinggemma-2, dim 768. Confirm it is in the served list.
#    Decision endpoint: drex on cachyos, base MUST include /v1. If it refuses,
#    check drex.service on cachyos before anything else (~/AGENTS.md).
```

- [ ] **Step 4: Smoke run at N=2000 on devserver**

```bash
ssh zosma@devserver
cd ~/code/pi-packages/kosha-phase-10-proof
KOSHA_BENCH_DSN='postgresql://brain:<pw>@127.0.0.1:<port>/kosha_bench' \
KOSHA_ENDPOINT=<embed-endpoint> \
KOSHA_EMBEDDING_MODEL=<served-id> KOSHA_EMBEDDING_DIM=<probed-dim> \
KOSHA_DECISION_ENDPOINT=<decision-endpoint>/v1 \
KOSHA_SCALE_MEMORIES=2000 KOSHA_SCALE_QUERIES=16 \
npm run bench:scale
```

Expected: seed progress lines, a report block (recall@5, precision, noise, p50/p95, judge rate, embed rate, pinned line), `bench-results/scale-latest.json` written, exit 0, no `DEGRADED` line, no leak error. Record the printed numbers in the task notes.

- [ ] **Step 5: Guard check on devserver (live-DB refusal)**

```bash
KOSHA_BENCH_DSN='postgresql://brain:<pw>@127.0.0.1:<port>/brain' \
KOSHA_ENDPOINT=x KOSHA_EMBEDDING_MODEL=x KOSHA_EMBEDDING_DIM=768 KOSHA_DECISION_ENDPOINT=x \
  npm run bench:scale 2>&1 | head -3
# Expected: refusal saying "not a bench-owned database", BEFORE any DDL.
```

- [ ] **Step 6: Fix-forward if anything failed**

Any generator or runner bug found here: fix with a failing test first (Task 2 files), then re-run the smoke. Commit fixes on the branch and `git push`. Deviations from this plan: document them in the Deviations section below. Executor-documented deviations beat silent propagation.

## Deviations (filled during execution)

1. **Task 1 Step 2 — web typecheck needs Next.js route types.** A fresh worktree has no `web/.next`, so `npm run typecheck` fails on `LayoutProps` in `web/src/app/layout.tsx`. Fix: run `cd web && npx next typegen` once; typecheck then passes. (Reported by the task requester; recorded here per instruction.)

2. **Task 4 Step 2 — scratch clone moved out of the pi-packages monorepo.** The plan clones to `~/code/pi-packages/kosha-phase-10-proof`, but `~/code/pi-packages` is itself a monorepo with `workspaces: ["*"]`. Cloning there makes npm hoist kosha's deps into the shared `pi-packages/node_modules` and treats kosha as a workspace member: the first `npm ci` failed (EUSAGE, lockfile "out of sync") and a plain `npm install` modified the parent's tracked `package-lock.json` and hoisted `pg`/`tsx`/`vitest` into the shared tree — i.e. it touched another checkout, which the hard constraints forbid. Fix: clone to `~/code/kosha-phase-10-proof` (sibling of the live `~/code/kosha` service checkout, outside any workspace root), where `npm ci` succeeds cleanly. Restored the parent `package-lock.json` via git and removed the polluted clone; the parent `git status` is clean.

3. **Task 4 Step 4 — `KOSHA_ENDPOINT` must include `/v1`.** `src/embed.ts` builds `${endpoint}/embeddings`, so the endpoint has to be `http://100.73.184.79:8001/v1` (matching `docs/server.md`, which gives the shape `http://<gpu-host>:8001/v1`), not the bare `http://100.73.184.79:8001`. With the bare host the embed probe returned 404. The plan's `<embed-endpoint>` placeholder is read as the `/v1`-suffixed base. Not a code change; recorded so the 1M run and `docs/bench.md` use the right shape.

4. **Task 3/4 — bug in the plan's runner edge INSERT (fixed forward).** The plan's `scripts/bench-scale.ts` inserted edges with column list `(from_id, to_memory_id, kind)` but a two-expression tuple `VALUES ($1, $2)`, so Postgres rejected it: `INSERT has more target columns than expressions` (42601). The smoke run is the failing test. Fix: add the `'related'` literal to each tuple — `VALUES ($1, $2, 'related')` — matching the proven house style in `scripts/bench.ts:130`. Re-run of the smoke is the green check.

5. **Task 4/5 — HNSW index deferral for the 1M run (perf fix-forward).** The plan's runner lets `runMigrations` create `memories_hnsw` (schema.sql:26) and then seeds 1M rows against it. Incremental HNSW maintenance over 1M inserts is infeasibly slow (graph work per insert), so the runner now drops `memories_hnsw` right after migrations, seeds without it, and bulk-builds it once after seeding. The GIN index `memories_fts` (on a STORED generated tsvector) is left to fastupdate and is not deferred. Query-time measurement is unaffected: the index exists at query time either way. Smoke re-run at N=2000 is the green check.

6. **Task 2 fix-forward — scale-gen redesign after the first 1M run returned recall@5=0 (option A, owner-approved).** The original generator produced recall@5=0.000, precision=0, noise=0 across 64 queries at N=1M (failures 0/0, no superseded leaks; latency/throughput healthy). Two defects verified against the DB: (a) query templates used words absent from memory content ("current state", "last reviewed"), which `websearch_to_tsquery` ANDs to 0 matches — a bare corpus phrase matched 41,667; (b) each of 24 topics held ~41,667 near-identical memories, so relevant labels sat at vector rank 11,496-28,223 and nothing surfaced in top-5. Redesign (TDD, 2 new regression tests red→green): each cluster gets a unique anchor word plus a per-query tag (draft/final/copy) embedded in its 3 relevant memories; query templates use only words guaranteed present in that content, so FTS matches exactly the relevant set at any density; relevant selection excludes superseded memories (the recall pipeline filters `status='active'`, so a superseded label could never surface); queries are capped at 72 (3 per topic) so tags keep the relevant sets FTS-disjoint — more is rejected loudly. Generator stays deterministic (seed 42) and synthetic (Harborline). Validated at the density gate before the 1M re-run (Task 5).

7. **Execution — the referenced sub-skills are not installed on this machine.** There is no `executing-plans` or `finishing-a-development-branch` skill under `~/.pi/agent/skills` (searched the whole home directory). Executed the plan task-by-task manually (checkboxes + this Deviations section) and opened the PR with the standard `gh` flow instead.

8. **Task 5 ops — bench DB host is the tailnet IP, and the density gate config.** `docker port company-brain-db` maps 5432 to `100.98.23.124:5435` (tailnet bind), not `127.0.0.1` — a DSN with the loopback host gets ECONNREFUSED. The de-risking gate for the redesigned generator runs at N=240,000 (24 topics x 10,000/topic, ~1/4 of 1M density) with 64 queries, seed 42, and `KOSHA_SCALE_EMBED_CONCURRENCY=32` for speed (gate only; the published 1M run uses the default 8 so the seed-throughput number stays comparable). The gate must show recall@5 clearly above 0 and non-zero FTS match counts before the 1M re-run starts.

9. **Gate re-runs 2026-12-21 — three ops deviations, no code change.** (a) The first 480k gate run died at 302k with a `memories_entity_id_fkey` violation: a push to main triggered the CI bench workflow on the same devserver runner, which truncated the shared `kosha_bench` mid-seed. Fix: the scale gate now runs on an isolated `kosha_scale_bench` database (same container, same guard). (b) The container's default 64MB `/dev/shm` starved the parallel HNSW build (3+ hours, unfinished, devserver hung under load and was rebooted); recreated `company-brain-db` with `--shm-size=8g` (named volume preserved) and set `maintenance_work_mem='4GB'`, `max_parallel_maintenance_workers=8` on `kosha_bench`/`kosha_scale_bench`. (c) Density clarification: `scale-gen` scales `entityCount = ceil(n/5000)` (480k → 96 entities, 1M → 200), so per-entity density is constant at 5,000; the density axis that grows with n is per-topic (24 topics fixed): 10k/topic at 240k, 20k at 480k, ~41.7k at 1M. The 480k step remains the right midpoint on that axis.

10. **Gate re-runs 2026-12-21, part 2 — two runner fixes (code).** (a) `1eec3e1`: a transient `ETIMEDOUT` from the embedding endpoint at ~430k killed run 3; `withRetry` (3 attempts, 5s backoff) now wraps embed and rerank calls; startup probes stay single-attempt. (b) `2c5c5f9`: run 4 wedged for 48 min inside `runMigrations` because run 3 left 434k rows in `kosha_scale_bench` and the migration's incremental `CREATE INDEX memories_hnsw` over stale rows is the slow path the bench avoids; the runner now truncates leftovers before migrating (42P01 ignored on fresh DBs). The 8 parallel build workers also pegged devserver at load 40, starving ssh/psql — a symptom of the same wedge.

11. **1M published run config (ZOS-390, launched 2026-12-22 01:20 local).** After the 480k gate passed (recall@5 0.661), the 1M run launched at `KOSHA_SCALE_EMBED_CONCURRENCY=16` — lowered from the gate's 32 at the user's request to protect the server — with `maintenance_work_mem='8GB'` and the index build kept at 8 parallel workers (raising workers is what stresses the box; the 8-worker build completed cleanly at 480k). Honest cost: seeding ~16h at ~17/s (vs ~8h at concurrency 32), plus a multi-hour bulk index build. The published seed-throughput number must state concurrency=16. Isolated DB `kosha_scale_bench`, tmux session `scale1m`, fixed log `/tmp/kosha-scale-1m.log` (no date rotation — that false-fired the 480k watch).

---

### Task 5: The 1M run on devserver

**Files:** none in the repo (ops only). Output: `bench-results/scale-latest.json` on devserver plus the numbers recorded here.

- [ ] **Step 1: Start the run under tmux (hours, do not run over a bare ssh session)**

```bash
ssh zosma@devserver
tmux new -s scale
cd ~/code/pi-packages/kosha-phase-10-proof
KOSHA_BENCH_DSN='postgresql://brain:<pw>@127.0.0.1:<port>/kosha_bench' \
KOSHA_ENDPOINT=<embed-endpoint> \
KOSHA_EMBEDDING_MODEL=<served-id> KOSHA_EMBEDDING_DIM=<probed-dim> \
KOSHA_DECISION_ENDPOINT=<decision-endpoint>/v1 \
  npm run bench:scale 2>&1 | tee /tmp/kosha-scale-$(date +%F).log
# Detach: Ctrl-b d. Monitor: tmux attach -t scale or tail -f /tmp/kosha-scale-*.log
```

Defaults apply: 1,000,000 memories, 64 queries, seed 42, embed concurrency 8. Expect hours (embedding 1M texts plus HNSW maintenance during inserts). The bench truncates `kosha_bench` at seed time, so previous bench data is gone by design (scratch space).

- [ ] **Step 2: Record the numbers when it completes**

From the final report block (or `bench-results/scale-latest.json`), record here:

```
date:            <run date>
embedding id:    <served id> (dim <dim>)
judge model:     <KOSHA_JUDGE_MODEL or null>
recall@5:        <metrics.recallAtK>
precision@5:     <metrics.precisionInTopK>
noise:           <metrics.noiseRate>
p50 / p95 (ms):  <metrics.p50Ms> / <metrics.p95Ms>
judge throughput:<timings.judgePerSec> decisions/s (<timings.judgeCalls> calls)
seed throughput: <timings.embedPerSec> memories/s (<timings.seedSeconds> s)
failures:        <failures.embed> / <failures.rerank>   (must be 0/0)
leaks:           <supersededLeaks>                     (must be empty)
```

If `failures` are nonzero or leaks are non-empty, the run is DEGRADED. Re-run once after checking `drex.service` and the embedding endpoint. If it persists, stop and report. Honest numbers rule: a degraded run is not published.

- [ ] **Step 3: Keep the devserver scratch clone for Task 6.** Remove it only after the PR merges (Task 7).

---

### Task 6: F2 — ablation re-run + publish (README + runner spec)

**Files:**
- Create: `docs/bench.md`
- Change: `README.md`

- [ ] **Step 1: Re-run the ablation bench on devserver (post-B2 link paths, pinned set)**

Same shell as Task 5, inside the scratch clone:

```bash
KOSHA_BENCH_DSN='postgresql://brain:<pw>@127.0.0.1:<port>/kosha_bench' \
KOSHA_ENDPOINT=<embed-endpoint> \
KOSHA_EMBEDDING_MODEL=<served-id> KOSHA_EMBEDDING_DIM=<probed-dim> \
KOSHA_DECISION_ENDPOINT=<decision-endpoint>/v1 \
  npm run bench
```

Expected: 4-arm table, `bench-results/latest.json`, gate line. Record the `full` arm row (recall@5, precision@5, noise, p50, p95) and the pinned line. The gate may pass or fail on noise. Record what it printed honestly. The README publishes the numbers either way (ZOS-396 tracks the precision floor separately).

- [ ] **Step 2: Write `docs/bench.md` (the runner spec)**

Create `docs/bench.md` with exactly this content. Fill the two `<...>` runtime slots from the probes and runs. Keep the claim wording verbatim:

````markdown
# Kosha retrieval bench — method + reproducibility

Published claim: **retrieval quality proven by ablation + scale** (roadmap
Phase 10 / F2, ZOS-391). Every number in README "Benchmarks" is transcribed
from a run of the commands below, never hand-typed from memory.

## What runs where

- **Ablation** (`npm run bench`): the synthetic fixture corpus
  (`tests/fixtures/bench-corpus.json`, fictional company Harborline), 4 arms
  (full / no-judge / fts-only / vector-only). Runs in CI on the self-hosted
  devserver runner (push-to-main + workflow_dispatch only).
- **Scale** (`npm run bench:scale`): 1,000,000 synthetic memories with link
  edges, generated deterministically by `scripts/scale-gen.ts` (seed 42).
  Manual run on devserver under tmux. It takes hours. Never run it on omarchy
  or GH-hosted runners (tailnet endpoints unreachable, capacity limits).
  Both runs write into a bench-owned database only (`KOSHA_BENCH_DSN`). The
  runner refuses any database whose name lacks "bench".

## Pinned model set (ids are never assumed, probe first)

```bash
curl -s <embed-endpoint>/v1/models   # served embedding ids
```

As of the runs below: embeddings `<served-id>` (dim `<dim>`), decision
endpoint `<decision-endpoint>/v1` (base includes `/v1`, `decide()` posts
`<base>/systemone`), judge model `<KOSHA_JUDGE_MODEL or null>`.

## Env

| Var | Needed | Meaning |
|---|---|---|
| `KOSHA_BENCH_DSN` | yes | bench-owned database (name must include "bench") |
| `KOSHA_ENDPOINT` | yes | embeddings endpoint (llama-swap) |
| `KOSHA_EMBEDDING_MODEL` / `KOSHA_EMBEDDING_DIM` | yes | pinned embedding id + dim |
| `KOSHA_DECISION_ENDPOINT` | yes | judge/decision base, includes `/v1` |
| `KOSHA_LLM_MODEL` / `KOSHA_JUDGE_MODEL` | no | recorded in results when present |
| `KOSHA_SCALE_MEMORIES` | no | scale run size (default 1000000) |
| `KOSHA_SCALE_QUERIES` | no | labeled queries (default 64) |
| `KOSHA_SCALE_SEED` | no | generator seed (default 42) |
| `KOSHA_SCALE_EMBED_CONCURRENCY` | no | embed pool width (default 8) |

## Commands

```bash
npm run bench                                    # ablation (fixture corpus)
KOSHA_SCALE_MEMORIES=1000000 npm run bench:scale # scale (devserver, tmux)
```

## Metrics

recall@5, precision@5 (informational, the fixture caps it, see the TARGETS
comment in `scripts/bench.ts`), noise rate, p50/p95 per-query latency, judge
throughput (decisions/s during the query phase), seed throughput
(memories/s). Targets gate the fixture ablation only. The scale run reports
honest numbers without a gate.
````

- [ ] **Step 3: Add the README Benchmarks section**

In `README.md`, insert a new section immediately before the line `## Web` (after the `## Decision layer (opt-in)` section). Fill every `<...>` slot from the Task 5 and Task 6 Step 1 outputs. Exact mapping: the ablation row comes from the `full` arm row of the `npm run bench` table. The scale block comes from the `bench-results/scale-latest.json` fields recorded in Task 5 Step 2. Keep the claim sentence verbatim:

````markdown
## Benchmarks

Retrieval quality proven by ablation + scale — not "best in class" (no
outside baseline yet). Method, pinned model ids, and exact reproduction
commands: [docs/bench.md](docs/bench.md).

**Ablation** — synthetic fixture corpus, <ablation-run-date>:

| arm | recall@5 | precision@5 | noise | p50 (ms) | p95 (ms) |
|---|---|---|---|---|---|
| full | <r> | <p> | <n> | <p50> | <p95> |

**Scale** — 1,000,000 memories + link edges, seed 42, <scale-run-date>,
devserver:

| metric | value |
|---|---|
| recall@5 | <r> |
| noise | <n> |
| p50 / p95 (ms) | <p50> / <p95> |
| judge throughput | <j> decisions/s |
| seed throughput | <s> memories/s |
````

- [ ] **Step 4: Gates**

Run: `npm test && npm run typecheck`
Expected: all green (docs-only changes, suite unchanged from Task 3).

- [ ] **Step 5: Commit**

```bash
git add docs/bench.md README.md
git commit -m "docs: publish ablation + 1M scale benchmark results (ZOS-391)"
git push
```

---

### Task 7: Final gates, PR, ticket closure

- [ ] **Step 1: Full gates on the branch**

```bash
npm test && npm run typecheck
git status --short   # clean
git log --oneline main..HEAD   # expect: plan doc, generator, runner, publish docs (4+ commits)
```

- [ ] **Step 2: Open the PR (use the finishing-a-development-branch sub-skill)**

Title: `Phase 10: proof — 1M scale bench + published results`. Body: link ZOS-390 + ZOS-391, parent ZOS-395. Summarize: generator + runner (F1), devserver run numbers (F1), README + runner spec (F2). List any deviations from the Deviations section. Merge-commit style per the relay pattern.

- [ ] **Step 3: Merge, cleanup, tickets**

After merge: verify ancestor and clean tree, then `git worktree remove ../kosha-phase-10-proof`, `git worktree prune`, and fast-forward `main` in the main clone. Delete the devserver scratch clone `~/code/pi-packages/kosha-phase-10-proof`. Mark ZOS-390 and ZOS-391 Done in Linear.

---

## Verification (phase exit criteria, from the roadmap)

- [ ] 1M seed + recall numbers produced on devserver (Task 5 Step 2 record is filled).
- [ ] Runner reproducible on devserver: `docs/bench.md` plus the committed scripts reproduce both tables from env and probes alone.
- [ ] Claim wording in README is exactly "retrieval quality proven by ablation + scale" (no "best in class").
- [ ] `npm test` + `npm run typecheck` green. Existing bench CI workflow untouched. No pull_request triggers added anywhere.
- [ ] No real-corpus data committed (everything synthetic). No secret values in any committed file or log.
- [ ] ZOS-390 + ZOS-391 Done. Phase 11 untouched (separate plan).