# Kosha Growth Roadmap — Phase 1: Recall Audit + Bench Scaffold — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Diagnose why kosha recall returns noisy results (ZOS-375/A1) and scaffold a re-runnable retrieval bench with ablation arms (ZOS-376/A3) so Phase 2 can fix recall against measured targets.

**Architecture:** Pure diagnostics + tooling. No changes to `src/recall.ts` or any runtime behavior — the audit walks the existing recall path against the real corpus (output stays local, never committed) and writes a failure-mode doc with synthetic examples only. The bench seeds a synthetic fixture corpus into a **separate bench database**, runs four ablation arms (full / no-judge / fts-only / vector-only) through the unchanged `recall()` API, prints metrics against default targets, and runs as the first CI job on the self-hosted devserver runner.

**Tech Stack:** TypeScript (Node ≥24), tsx, vitest, Postgres + pgvector, GitHub Actions (self-hosted runner).

**Roadmap:** `docs/superpowers/roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md`

**Phase:** Phase 1: Recall audit + bench scaffold (ZOS-375, ZOS-376). Phase 2 (targeted fix) and Phase 3 (recall-driven remember) are out of scope — they need their own plans.

---

## Ground truth established during planning (verified 2026-12-19 against live systems)

- **Real corpus:** container `company-brain-db` on the devserver, Postgres user `brain`, database `brain`. The container publishes its port on the devserver's tailnet address, so the DB is reachable from the machine running this plan — the audit runs **here**, never from a checkout on the devserver (the live `kosha-web.service` runs from one; do not touch its working directory or install anything there).
- **Confirmed by code reading (re-verify against live behavior in Task 3):**
  - The MCP tool path does **not** wire the judge reranker: `web/src/lib/mcp-tools.ts` calls `recall({ db, embed }, args)`. The REST path does (`web/src/app/api/recall/route.ts` passes `rerank`). Since MCP is the primary harness path, "judge rerank off" is a confirmed root-cause candidate.
  - No score threshold anywhere in the recall path (`src/recall.ts`).
  - RRF fusion is equal-weight with k=60 (`src/rrf.ts`, called from `src/recall.ts:96`).
  - Embed failure silently degrades to FTS-only (`src/recall.ts:66-80`); rerank failure silently keeps RRF order (`src/recall.ts:104-119`); `decide()` has a process-wide circuit breaker that skips calls after any failure (`src/decision.ts`).
- **Live model config (probed 2026-12-19):** embeddings `embeddinggemma-2` (dim 768, confirmed answering) at the cachyos llama-swap endpoint; decision endpoint on the drex service — `decide()` posts `<base>/systemone`, so the base **must** include `/v1`. **Pin decision (resolved 2026-12-19):** the spec's original pin `embeddinggemma-300m-qat` was a mistake (no endpoint serves it); the owner confirmed pin `embeddinggemma-2` (dim 768). Spec and ZOS-376 updated. The bench/audit still pin from env at run time and record ids — never assume (probe `curl -s <endpoint>/v1/models`).
- **Judge endpoint health:** as of 2026-12-19 the decision endpoint did not answer from this machine — verify `drex.service` on cachyos before any rerank arm (AGENTS.md: check that service first when the decision endpoint errors). **Resolved during execution:** `drex.service` started and enabled at boot on cachyos; judge probes now answer (qualitative probe result recorded in `docs/recall-audit.md`: identical score for all 10 hits).
- **Repo invariants to respect:** no behavior change to `recall`; existing tests unchanged and green; no real-corpus data in any committed file (fixture is fictional; doc uses synthetic examples; worksheet/output files stay in `/tmp`).
- **Live endpoint note:** the GH-hosted runners cannot reach the tailnet endpoint — that is why the bench job is self-hosted devserver-only. Do not add pull_request triggers (public repo RCE note in the workflow header).

**Branch:** all work happens on `phase-1-recall-audit-bench`, cut from `main` (Task 1 Step 0). Exit criteria diff against `main`.

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `tests/fixtures/bench-corpus.json` | Create | Synthetic corpus: fictional company "Harborline", 27 memories, 13 labeled queries |
| `tests/bench-corpus.test.ts` | Create | Fixture integrity: id uniqueness, references, label sanity |
| `scripts/bench-metrics.ts` | Create | Pure metric functions (recall@k, precision-in-top-k, noise rate, percentiles) |
| `tests/bench-metrics.test.ts` | Create | Metric unit tests (no DB) |
| `scripts/audit-recall.ts` | Create | A1 diagnostic walker: runs real `recall()` per query, prints hits (output stays local) |
| `docs/recall-audit.md` | Create | A1 deliverable: failure modes + root causes, synthetic examples only |
| `scripts/bench.ts` | Create | A3 bench: seeds fixture into bench DB, runs 4 arms, prints/writes metrics |
| `package.json` | Modify | Add `"bench": "tsx scripts/bench.ts"` |
| `.gitignore` | Modify | Ignore `bench-results/` |
| `.github/workflows/bench.yml` | Create | First CI job: bench on self-hosted devserver, push-main + dispatch only |

Task order rationale: fixture and metrics first (pure, testable, no infra); audit walker + doc next (A1 deliverable — its findings feed back into the fixture in Task 4 Step 2); bench runner after (smoke-tested against the same env); CI last.

---

### Task 1: Synthetic bench corpus fixture + integrity test

**Files:**
- Create: `tests/fixtures/bench-corpus.json`
- Test: `tests/bench-corpus.test.ts`

- [ ] **Step 0: Create the phase branch**

```bash
git checkout main && git pull --ff-only && git checkout -b phase-1-recall-audit-bench
```

All commits on this phase land on this branch; the exit criteria diff against `main`.

- [ ] **Step 1: Write the failing integrity test**

Create `tests/bench-corpus.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Fixture {
  company: string;
  entities: { name: string; kind: string; bio: string }[];
  memories: { id: string; entity: string; category: string; content: string; superseded_by: string | null }[];
  queries: { query: string; entity?: string; relevant: string[]; noise: string[] }[];
}

const corpus: Fixture = JSON.parse(
  readFileSync(new URL("./fixtures/bench-corpus.json", import.meta.url), "utf8"),
);

describe("bench corpus fixture", () => {
  it("has unique memory ids", () => {
    const ids = corpus.memories.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("references only known entities with valid kinds", () => {
    const entities = new Map(corpus.entities.map((e) => [e.name, e.kind]));
    expect(entities.size).toBeGreaterThan(0);
    for (const kind of entities.values()) expect(["human", "agent"]).toContain(kind);
    for (const m of corpus.memories) expect(entities.has(m.entity)).toBe(true);
    for (const q of corpus.queries) {
      if (q.entity !== undefined) expect(entities.has(q.entity)).toBe(true);
    }
  });

  it("uses only valid categories", () => {
    for (const m of corpus.memories) expect(["fact", "lesson", "howto"]).toContain(m.category);
  });

  it("has exactly one superseded memory pointing at an active one", () => {
    const superseded = corpus.memories.filter((m) => m.superseded_by !== null);
    expect(superseded.length).toBe(1);
    const target = corpus.memories.find((m) => m.id === superseded[0].superseded_by);
    expect(target).toBeDefined();
    expect(target!.superseded_by).toBeNull();
  });

  it("labels every query with existing, disjoint relevant/noise ids", () => {
    const ids = new Set(corpus.memories.map((m) => m.id));
    for (const q of corpus.queries) {
      expect(q.relevant.length).toBeGreaterThan(0);
      for (const id of [...q.relevant, ...q.noise]) expect(ids.has(id)).toBe(true);
      expect(q.relevant.filter((id) => q.noise.includes(id))).toEqual([]);
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/bench-corpus.test.ts`
Expected: FAIL — `ENOENT` reading `tests/fixtures/bench-corpus.json`.

- [ ] **Step 3: Create the fixture corpus**

Create `tests/fixtures/bench-corpus.json`. Fictional company only — never real corpus content. Traps map to the spec's candidate failure modes: `m06` superseded (must never be returned), `m27`/`m02` same-topic-different-knowledge noise, `m09`/`m22` near-duplicate paraphrases (backups kept 30 days; vector finds, FTS may miss), `m15` lexical-only token `HBN-4412`, `m14` paraphrase of "credentials" (vector-only), `m16`/`m13` topic-overlap noise, `m01` vs `m02` entity/scene traps.

```json
{
  "company": "Harborline (fictional logistics SaaS)",
  "entities": [
    { "name": "maya", "kind": "human", "bio": "Engineering lead at Harborline" },
    { "name": "jonas", "kind": "human", "bio": "SRE at Harborline" },
    { "name": "lin", "kind": "human", "bio": "Product manager at Harborline" },
    { "name": "oncall-bot", "kind": "agent", "bio": "Runbook bot that posts deploy results" }
  ],
  "memories": [
    { "id": "m01", "entity": "maya", "category": "fact", "content": "Harborline's staging deploy window is Tuesday and Thursday, never Friday", "superseded_by": null },
    { "id": "m02", "entity": "maya", "category": "fact", "content": "Harborline's production deploy freeze runs the last week of every quarter", "superseded_by": null },
    { "id": "m03", "entity": "jonas", "category": "howto", "content": "To deploy Harborline to production, run ./scripts/deploy.sh prod --confirm and watch the canary for ten minutes", "superseded_by": null },
    { "id": "m04", "entity": "jonas", "category": "lesson", "content": "The March 2026 production outage happened because a deploy skipped the canary wait", "superseded_by": null },
    { "id": "m05", "entity": "oncall-bot", "category": "fact", "content": "oncall-bot posts deploy results to the #deploys channel within two minutes of completion", "superseded_by": null },
    { "id": "m06", "entity": "maya", "category": "fact", "content": "Staging deploys happen every weekday morning", "superseded_by": "m01" },
    { "id": "m07", "entity": "lin", "category": "fact", "content": "The Harborline Q3 roadmap centers on the customer portal revamp", "superseded_by": null },
    { "id": "m08", "entity": "lin", "category": "lesson", "content": "Customers asked for portal revamp features most in the 2026-05 survey", "superseded_by": null },
    { "id": "m09", "entity": "jonas", "category": "fact", "content": "Harborline's database backups run nightly at 02:00 UTC and are kept for 30 days", "superseded_by": null },
    { "id": "m10", "entity": "jonas", "category": "howto", "content": "To restore a Harborline database, follow the wal-g backup-fetch runbook in docs/restore.md", "superseded_by": null },
    { "id": "m11", "entity": "maya", "category": "lesson", "content": "Never merge a pull request that touches the deploy scripts without jonas's review", "superseded_by": null },
    { "id": "m12", "entity": "lin", "category": "fact", "content": "The pricing page refresh shipped in April 2026", "superseded_by": null },
    { "id": "m13", "entity": "jonas", "category": "fact", "content": "The staging cluster runs Kubernetes 1.29 since March 2026", "superseded_by": null },
    { "id": "m14", "entity": "maya", "category": "howto", "content": "To rotate Harborline's staging API keys, run make rotate-keys STAGE=staging", "superseded_by": null },
    { "id": "m15", "entity": "lin", "category": "fact", "content": "Ticket HBN-4412 tracks the portal login bug", "superseded_by": null },
    { "id": "m16", "entity": "jonas", "category": "lesson", "content": "Kubernetes upgrades break canary health checks until the probe paths are updated", "superseded_by": null },
    { "id": "m17", "entity": "maya", "category": "fact", "content": "The on-call rotation is weekly and announced in #eng-ops every Monday", "superseded_by": null },
    { "id": "m18", "entity": "lin", "category": "lesson", "content": "The portal revamp slipped two weeks because of the auth migration", "superseded_by": null },
    { "id": "m19", "entity": "jonas", "category": "fact", "content": "Production Postgres runs 16 cores and 64 GB on the Frankfurt cluster", "superseded_by": null },
    { "id": "m20", "entity": "maya", "category": "fact", "content": "The API rate limit is 600 requests per minute per key", "superseded_by": null },
    { "id": "m21", "entity": "lin", "category": "howto", "content": "To file a customer bug, use the intake form in the support handbook", "superseded_by": null },
    { "id": "m22", "entity": "jonas", "category": "fact", "content": "Backup retention was extended to 30 days in June 2026", "superseded_by": null },
    { "id": "m23", "entity": "maya", "category": "lesson", "content": "A deploy freeze is lifted early only with the CTO's sign-off", "superseded_by": null },
    { "id": "m24", "entity": "oncall-bot", "category": "fact", "content": "oncall-bot escalates unresolved pages to jonas after ten minutes", "superseded_by": null },
    { "id": "m25", "entity": "lin", "category": "fact", "content": "Four enterprise customers are on the portal beta", "superseded_by": null },
    { "id": "m26", "entity": "jonas", "category": "howto", "content": "To add a staging namespace, copy the template in infra/templates", "superseded_by": null },
    { "id": "m27", "entity": "maya", "category": "fact", "content": "Staging deploys after 14:00 UTC avoid the morning build queue", "superseded_by": null }
  ],
  "queries": [
    { "query": "when can we deploy to staging?", "relevant": ["m01"], "noise": ["m27", "m02"] },
    { "query": "how do I deploy to production safely?", "entity": "jonas", "relevant": ["m03", "m04"], "noise": ["m01", "m16"] },
    { "query": "why did the production outage happen?", "relevant": ["m04"], "noise": ["m16", "m13"] },
    { "query": "how do I rotate the staging credentials?", "relevant": ["m14"], "noise": ["m20", "m13"] },
    { "query": "what is ticket HBN-4412 about?", "relevant": ["m15"], "noise": ["m25", "m12"] },
    { "query": "what is the portal revamp status?", "relevant": ["m07", "m08", "m18", "m25"], "noise": ["m12", "m15"] },
    { "query": "how long are database backups kept?", "relevant": ["m09", "m22"], "noise": ["m10", "m19"] },
    { "query": "how do I restore the database?", "relevant": ["m10"], "noise": ["m09", "m22"] },
    { "query": "who reviews deploy script changes?", "relevant": ["m11"], "noise": ["m03", "m17"] },
    { "query": "what is the on-call rotation?", "relevant": ["m17", "m24"], "noise": ["m05", "m01"] },
    { "query": "what are the API rate limits?", "relevant": ["m20"], "noise": ["m14", "m13"] },
    { "query": "when is the production deploy freeze?", "relevant": ["m02", "m23"], "noise": ["m01", "m27"] },
    { "query": "what Kubernetes version does staging run?", "relevant": ["m13"], "noise": ["m16", "m26"] }
  ]
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/bench-corpus.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add tests/fixtures/bench-corpus.json tests/bench-corpus.test.ts
git commit -m "test: synthetic bench corpus fixture with integrity checks (A3 scaffold)"
```

---

### Task 2: Bench metrics module (TDD)

**Files:**
- Create: `scripts/bench-metrics.ts`
- Test: `tests/bench-metrics.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/bench-metrics.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { mean, noiseRate, percentile, precisionInTopK, recallAtK } from "../scripts/bench-metrics";

describe("recallAtK", () => {
  it("counts relevant hits in top-k", () => {
    expect(recallAtK(["a", "b", "c"], ["a", "x", "b", "y"], 5)).toBeCloseTo(2 / 3);
  });
  it("limits the window to k", () => {
    expect(recallAtK(["a", "b", "c"], ["a", "x"], 2)).toBeCloseTo(1 / 3);
  });
  it("returns 0 when nothing is returned", () => {
    expect(recallAtK(["a"], [], 5)).toBe(0);
  });
  it("returns 1 when there is nothing relevant to find", () => {
    expect(recallAtK([], ["x"], 5)).toBe(1);
  });
});

describe("precisionInTopK", () => {
  it("divides hits by min(k, returned)", () => {
    expect(precisionInTopK(["a", "b"], ["a", "b", "x", "y"], 5)).toBeCloseTo(2 / 4);
    expect(precisionInTopK(["a"], ["a", "x"], 5)).toBeCloseTo(1 / 2);
  });
  it("returns 0 when nothing is returned", () => {
    expect(precisionInTopK(["a"], [], 5)).toBe(0);
  });
});

describe("noiseRate", () => {
  it("counts noise-labeled hits over the same denominator as precision", () => {
    expect(noiseRate(["x", "y"], ["x", "z", "w"], 5)).toBeCloseTo(1 / 3);
  });
  it("returns 0 when nothing is returned", () => {
    expect(noiseRate(["x"], [], 5)).toBe(0);
  });
});

describe("percentile", () => {
  it("interpolates linearly (numpy 'linear' convention)", () => {
    expect(percentile([10, 20, 30, 40], 50)).toBe(25);
    expect(percentile([10, 20, 30, 40], 95)).toBeCloseTo(38.5);
  });
  it("handles empty and single-value input", () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([7], 95)).toBe(7);
  });
});

describe("mean", () => {
  it("averages values and returns 0 for empty input", () => {
    expect(mean([1, 2, 3])).toBe(2);
    expect(mean([])).toBe(0);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/bench-metrics.test.ts`
Expected: FAIL — cannot resolve `../scripts/bench-metrics`.

- [ ] **Step 3: Write the minimal implementation**

Create `scripts/bench-metrics.ts`:

```ts
/** Pure metric functions for the retrieval bench — no DB, no I/O. */

/** Fraction of relevant ids found in the top-k window. */
export function recallAtK(relevant: string[], top: string[], k: number): number {
  if (relevant.length === 0) return 1;
  if (top.length === 0) return 0;
  const hits = top.slice(0, k).filter((id) => relevant.includes(id)).length;
  return hits / relevant.length;
}

/** Relevant share of the returned window (denominator min(k, returned)). */
export function precisionInTopK(relevant: string[], top: string[], k: number): number {
  if (top.length === 0) return 0;
  const window = top.slice(0, k);
  return window.filter((id) => relevant.includes(id)).length / window.length;
}

/** Noise-labeled share of the returned window (same denominator as precision). */
export function noiseRate(noise: string[], top: string[], k: number): number {
  if (top.length === 0) return 0;
  const window = top.slice(0, k);
  return window.filter((id) => noise.includes(id)).length / window.length;
}

/** Percentile with linear interpolation (numpy 'linear'); 0 for empty input. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * (p / 100);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/bench-metrics.test.ts`
Expected: PASS (11 tests).

- [ ] **Step 5: Commit**

```bash
git add scripts/bench-metrics.ts tests/bench-metrics.test.ts
git commit -m "feat: bench metric functions with unit tests (A3 scaffold)"
```

---

### Task 3: A1 audit — walk the recall path against the real corpus

**Diagnostic task. Nothing this task produces gets committed except `docs/recall-audit.md` (Task 4). Worksheets, query lists, and raw output live in `/tmp` and are never committed, never pasted into any file except aggregated/redacted findings in the doc.**

**Files:**
- Create: `scripts/audit-recall.ts` (committed; contains no corpus data)
- Local only (never committed): `/tmp/audit-queries.txt`, `/tmp/audit-out.jsonl`, `/tmp/audit-worksheet.md`

- [ ] **Step 1: Establish corpus access from this machine**

The corpus DB publishes its port on the devserver's tailnet address, so run the audit **from this machine**, from this repo's checkout on the phase branch — never from a checkout on devserver itself (the live `kosha-web.service` runs from one; do not touch its working directory or install anything there). Get the live DSN from the service's env file (credentials stay out of every committed file):

```bash
ssh zosma@devserver 'grep KOSHA_DSN ~/.config/kosha-web.env'
# Export it here as AUDIT_DSN, rewriting host:port to the tailnet-published one
# (container `company-brain-db`; find the published port with `docker port` on devserver).
pg_isready -h <devserver-tailnet> -p <published-port>
```

- [ ] **Step 2: Confirm the live model ids and endpoint health**

Ground truth records the live config (embeddings `embeddinggemma-2`, dim 768, at the cachyos llama-swap endpoint; decision endpoint on the drex service, base includes `/v1`). Verify before walking — never assume ids:

```bash
curl -s <embed-endpoint>/v1/models | python3 -c 'import json,sys; print([m["id"] for m in json.load(sys.stdin)["data"]])'
# Decision endpoint liveness (decide() posts <base>/systemone; any HTTP code means
# the service answers; 000 means it is down):
curl -s -m 8 -o /dev/null -w '%{http_code}\n' -X POST <decision-endpoint>/systemone -H 'content-type: application/json' -d '{}'
```

If the decision endpoint is down, check `drex.service` on cachyos (AGENTS.md) — the rerank walk is blocked until it answers. Record: endpoint, embedding model id + dim, decision endpoint, judge model id (confirm from the service config, never assume). **Pin decision (resolved):** the spec's original `embeddinggemma-300m-qat` was a mistake; the owner confirmed `embeddinggemma-2` (dim 768) — spec and ZOS-376 updated. The audit uses the live ids.

- [ ] **Step 3: Profile the corpus (aggregate counts only — safe to record)**

```bash
psql "$AUDIT_DSN" -tAc "select status, count(*) from memories group by status"
psql "$AUDIT_DSN" -tAc "select category, count(*) from memories where status='active' group by category"
# Find the backfill marker for the ~292 backfill-batch memories:
psql "$AUDIT_DSN" -tAc "select distinct left(coalesce(provenance->>'session_id',''),24) from memories limit 12"
```

From the distinct session_id prefixes, identify the backfill batch (e.g. a `backfill`-like prefix) and count it. Note the count in the worksheet (it should be ≈292 for the backfilled batch; if not, note the actual number — the roadmap figure may be stale).

- [ ] **Step 4: Build the audit query list**

Hand-pick 20-40 queries into `/tmp/audit-queries.txt` (one per line; optional `entity|query` prefix) covering each candidate failure mode: entity scoping, same-topic noise, paraphrase, lexical-only token, superseded staleness, embedding mismatch. Phrase them generically; the file stays in `/tmp`, never committed. Real past queries live in harness session dirs on devserver — pulling them is optional and they stay in `/tmp` too.

- [ ] **Step 5: Add the audit walker script (committed)**

Create `scripts/audit-recall.ts`:

```ts
/**
 * A1 audit walker — runs the real recall path against the configured corpus
 * and prints top-k hits per query as JSON lines.
 *
 * PRIVACY: output contains real corpus content. Write it only to /tmp (or a
 * terminal); never commit output, and never copy raw pairs into docs — only
 * aggregated/redacted findings belong in docs/recall-audit.md.
 *
 * Usage: npx tsx scripts/audit-recall.ts <queries-file> [--limit N] [--dim-check]
 * Queries file: one query per line; optional "entity|query" prefix.
 * Env: standard KOSHA_* config. Omit KOSHA_DECISION_ENDPOINT to walk the
 * production MCP path (which wires no reranker); set it to walk the full path.
 * --dim-check skips the walk: re-embed a few stored memories and print cosine
 * similarity against the stored vectors (embedding model/dim mismatch check).
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../src/config";
import { createDb } from "../src/db";
import { createEmbedder } from "../src/embed";
import { createReranker } from "../src/reranker";
import { recall } from "../src/recall";

async function main(): Promise<void> {
  const [file, ...rest] = process.argv.slice(2);
  const dimCheck = rest.includes("--dim-check");
  if (!file && !dimCheck) throw new Error("usage: audit-recall.ts <queries-file> [--limit N] [--dim-check]");
  const flag = rest.indexOf("--limit");
  const limit = flag >= 0 ? Number(rest[flag + 1]) : 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("--limit must be an integer 1-50");
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  const embed = createEmbedder(cfg);
  const rerank = cfg.decisionEndpoint ? createReranker(cfg) : undefined;
  try {
    // Probe both endpoints once before walking: recall() swallows embed/rerank
    // failures silently, and a degraded walk looks like a plausible result.
    await embed("endpoint probe");
    if (rerank) await rerank({ query: "probe", hits: [{ id: "p", text: "probe memory" }] });

    if (dimCheck) {
      const rows = await db.query<{ id: string; content: string }>(
        "SELECT id, content FROM memories WHERE status = 'active' LIMIT 5",
      );
      for (const row of rows) {
        const fresh = await embed(row.content);
        const [sim] = await db.query<{ cos: number }>(
          "SELECT 1 - (embedding <=> $1::vector) AS cos FROM memories WHERE id = $2",
          [JSON.stringify(fresh), row.id],
        );
        console.log(JSON.stringify({ id: row.id, cosine_vs_stored: sim?.cos }));
      }
      return;
    }

    const deps = { db, embed, rerank };
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const pipe = trimmed.indexOf("|");
      const entity = pipe > 0 ? trimmed.slice(0, pipe) : undefined;
      const query = pipe > 0 ? trimmed.slice(pipe + 1) : trimmed;
      const hits = await recall(deps, { query, entity, limit });
      console.log(JSON.stringify({
        query,
        entity: entity ?? null,
        hits: hits.map((h) => ({ id: h.id, entity: h.entity, category: h.category, content: h.content })),
      }));
    }
  } finally {
    await db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) void main();
```

- [ ] **Step 6: Run the walk twice (no-rerank = production MCP path; with rerank = full path)**

From this machine, repo root, phase branch. The audit points at the live DB read-only — `recall` only SELECTs. The walker probes embed + rerank once and throws on failure, so a dead endpoint stops the run instead of producing a believable degraded walk:

```bash
# No-rerank walk (mirrors the shipped MCP path — web/src/lib/mcp-tools.ts wires no reranker):
KOSHA_DSN="$AUDIT_DSN" KOSHA_ENDPOINT=<endpoint> KOSHA_EMBEDDING_MODEL=<id> KOSHA_EMBEDDING_DIM=<dim> \
  npx tsx scripts/audit-recall.ts /tmp/audit-queries.txt --limit 10 > /tmp/audit-out-norerank.jsonl
# Full walk (adds the decision-endpoint reranker; base includes /v1):
KOSHA_DSN="$AUDIT_DSN" KOSHA_ENDPOINT=<endpoint> KOSHA_EMBEDDING_MODEL=<id> KOSHA_EMBEDDING_DIM=<dim> \
KOSHA_DECISION_ENDPOINT=<decision-endpoint>/v1 \
  npx tsx scripts/audit-recall.ts /tmp/audit-queries.txt --limit 10 > /tmp/audit-out-rerank.jsonl
```

Expected: one JSON line per query. A failing endpoint now throws at the probe — fix it (Ground truth names the suspects) rather than reading the degraded output as a result.

- [ ] **Step 7: Classify hits and compute baseline numbers (worksheet in /tmp)**

For each query, skim the top-10 in both walks and label each hit: `relevant` / `noise-rubric-0..2` (per `src/reranker.ts` rubric) / `wrong-entity` / `stale`. Record in `/tmp/audit-worksheet.md`:
- Per query: which hits are noise in the no-rerank walk vs the rerank walk (does rerank actually demote?).
- Rough baseline precision@5 and recall@5 on a 10-20 query sample (aggregate numbers only — these go in the doc). Recall@5 cannot be fully labeled on a ~38k corpus: label the union of hits from both walks (the pooled set) and measure each walk's recall against that pool.
- Any query returning a superseded memory (should be impossible — status filter; if seen, that is a critical finding).

- [ ] **Step 8: Verify the code-level findings against live behavior**

Confirm each Ground-truth finding with evidence: (a) MCP path wires no reranker — check the live deployment serves this codebase (compare `web/src/lib/mcp-tools.ts` in the checkout with what runs); (b) no score threshold — noise survives at any rank; (c) embed-failure degradation — `src/recall.ts:66-80` citation (the audit walker probes instead of walking degraded); (d) RRF equal-weight k=60 — `src/rrf.ts` cite; (e) embedding model/dim mismatch — run `npx tsx scripts/audit-recall.ts --dim-check` (cosine ≈ 1 means stored vectors are comparable with fresh embeddings; low cosine is a prime noise suspect). Note which modes the data actually supports vs which are speculative.

- [ ] **Step 9: Clean up local artifacts note (no deletion required)**

Leave `/tmp/audit-*` files in place (they are ephemeral). Do not commit them. Confirm with `git status --short` that nothing under the repo except `scripts/audit-recall.ts` is new.

---

### Task 4: Failure-mode doc (A1 deliverable)

**Files:**
- Create: `docs/recall-audit.md`

- [ ] **Step 1: Write the doc**

Create `docs/recall-audit.md` with exactly this structure (fill in from `/tmp/audit-worksheet.md`; **synthetic/redacted examples only** — no real memory content, no real queries, no per-entity detail beyond what the README already publishes; aggregate counts are fine):

```markdown
# Recall audit — failure modes and root causes (ZOS-375 / Phase 1)

Date: <date> · Corpus: devserver company-brain, <N> memories (<active>/<superseded>),
entities: <count> · Models: embeddings <id> (dim <d>), judge <model id> at <decision endpoint>

## Method

Walked `recall()` (hybrid vector + FTS, RRF k=60, no threshold) against the live
corpus with `scripts/audit-recall.ts` over <N> queries (real-session queries +
hand-picked coverage queries), twice: without reranker (mirrors the shipped MCP
path) and with the decision-endpoint reranker. Classification used the rerank
rubric levels (src/reranker.ts). Raw pairs stayed local; this doc carries only
aggregate findings and synthetic examples from the bench fixture.

## Baseline numbers (sample, n=<n>)

| arm | recall@5 | precision@5 | noise share |
|---|---|---|---|
| no-rerank (MCP path) | … | … | … |
| with rerank | … | … | … |

## Failure modes

| # | Mode | Root cause (evidence) | Synthetic example (fixture id) | Phase 2 knob |
|---|---|---|---|---|
| 1 | Judge rerank off on the primary path | `web/src/lib/mcp-tools.ts:75` calls `recall({ db, embed })` — no reranker; REST path wires one | q1 returns m27/m02 (topic-overlap noise) unfiltered | Wire reranker into MCP recall |
| 2 | No score threshold | `src/recall.ts` returns all hits regardless of score | … | Threshold |
| 3 | FTS/vector weighting | RRF equal-weight k=60 (`src/rrf.ts`); lexical-only queries miss paraphrases | q4 (m14 paraphrase) / q5 (m15 token HBN-4412) | Fusion weights |
| 4 | Silent FTS-only degradation | `src/recall.ts:66-80` swallows embed errors | … | Fail loudly / metric |
| 5 | Entity scoping | … (from worksheet) | … | … |
| 6 | Stale/superseded leakage | Status filter holds in walks (<confirm>) | m06 never returned | — |

(Keep every row that the data supports; drop modes with no evidence and say so.)

## Fixture derivation

Synthetic examples derive from real failure patterns observed in the audit,
rewritten for the fictional company in tests/fixtures/bench-corpus.json.
Mapping: <mode → fixture ids>.

## Implications for Phase 2 / A3

- Default targets (precision@5 ≥ 0.90, noise ≤ 0.10, recall@5 ≥ 0.80) are
  <consistent with / need adjustment from> the baseline.
- Knobs Phase 2 can turn: <list, tied to modes above>.
```

- [ ] **Step 2: Fold audit findings back into the fixture + targets**

The doc's "Fixture derivation" section must describe something real: add fixture coverage for every failure mode the audit confirmed that `tests/fixtures/bench-corpus.json` does not yet trap (new memories/queries/labels, fictional company only), and check the audit baseline against `TARGETS` — if the doc's baseline section says a default floor is wrong, record the corrected value there (the constant itself lands in Task 5). Re-run the integrity test:

```bash
npx vitest run tests/bench-corpus.test.ts   # must stay PASS
```

- [ ] **Step 3: Privacy check before committing**

Take 3 real memory contents from the worksheet and grep the doc for them — every grep must return nothing:

```bash
grep -c "<real content string 1>" docs/recall-audit.md   # expect 0, and same for 2 and 3
grep -cE "<entity names from the private worksheet>" docs/recall-audit.md    # entity names beyond README's published set: expect 0
```

Also confirm no raw query strings from `/tmp/audit-queries.txt` appear verbatim (they are rephrased generically in the doc).

- [ ] **Step 4: Commit**

```bash
git add docs/recall-audit.md scripts/audit-recall.ts tests/fixtures/bench-corpus.json tests/bench-corpus.test.ts
git commit -m "docs: recall audit — failure modes, root causes, baseline (ZOS-375)"
```

---

### Task 5: Bench runner (`npm run bench`)

**Files:**
- Create: `scripts/bench.ts`
- Modify: `package.json` (scripts)
- Modify: `.gitignore`

- [ ] **Step 1: Add the npm script and gitignore entry**

In `package.json`, add to `"scripts"` (after `"backfill:seed"`):

```json
    "bench": "tsx scripts/bench.ts"
```

Append to `.gitignore`:

```
bench-results/
```

- [ ] **Step 2: Write the bench runner**

Create `scripts/bench.ts`. Arms remove exactly one component from the full pipeline; `src/recall.ts` is untouched (ablations are bench-side):

> **Post-review fix (commit 2f9bad2):** `assertBenchDb` now runs before any DDL with a strict name allowlist (name must contain "bench"); the `KOSHA_DSN` equality guard was removed; the rerank timeout default is 60s. The embedded block below has been synced on the flagged lines — `scripts/bench.ts` is authoritative.

```ts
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
import { createDb, vectorLiteral, type Db } from "../src/db";
import { createEmbedder, type Embedder } from "../src/embed";
import { createReranker, type Reranker } from "../src/reranker";
import { recall } from "../src/recall";
import type { MemoryHit } from "../src/types";
import { runMigrations } from "./migrate";
import { mean, noiseRate, percentile, precisionInTopK, recallAtK } from "./bench-metrics";

const K = 5;
// Floors from the A1 doc's baseline section (spec defaults). Honest limit: on
// this fixture a vector arm always returns 5 hits, so mean precision@5 cannot
// exceed ~0.31 (20 relevant labels over 13 queries) without shrinking the
// window — precision@5 >= 0.90 is reachable only via a score threshold
// (a Phase 2 knob). Recall targets are reachable by ranking alone.
const TARGETS = { recallAtK: 0.8, precisionAtK: 0.9, noiseRate: 0.1 };

interface Corpus {
  entities: { name: string; kind: string; bio: string }[];
  memories: { id: string; entity: string; category: string; content: string; superseded_by: string | null }[];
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
async function assertBenchDb(db: Db): Promise<void> {
  const [row] = await db.query<{ name: string }>("SELECT current_database() AS name");
  if (row.name.includes("bench")) return;
  const machines = await db.query<{ machine: string | null }>(
    "SELECT DISTINCT provenance->>'machine' AS machine FROM memories",
  );
  if (machines.some((m) => m.machine !== "bench")) {
    throw new Error(`refusing to truncate "${row.name}": not named *bench* and it holds non-bench memories`);
  }
};

async function seed(db: Db, embed: Embedder, corpus: Corpus): Promise<Map<string, string>> {
  // backfilled_files references entities; Postgres refuses TRUNCATE without it.
  await db.query("TRUNCATE memories, backfilled_files, entities");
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
  if (env.KOSHA_DSN && benchDsn === env.KOSHA_DSN) throw new Error("KOSHA_BENCH_DSN must not equal KOSHA_DSN (live DB protection)");
  const endpoint = env.KOSHA_ENDPOINT;
  const embeddingModel = env.KOSHA_EMBEDDING_MODEL;
  const embeddingDim = Number(env.KOSHA_EMBEDDING_DIM);
  const decisionEndpoint = env.KOSHA_DECISION_ENDPOINT;
  if (!endpoint) throw new Error("KOSHA_ENDPOINT is required for the bench");
  if (!embeddingModel) throw new Error("KOSHA_EMBEDDING_MODEL is required for the bench");
  if (!decisionEndpoint) throw new Error("KOSHA_DECISION_ENDPOINT is required for the bench");
  if (!Number.isFinite(embeddingDim) || embeddingDim <= 0) throw new Error("KOSHA_EMBEDDING_DIM must be a positive number");

  const corpus: Corpus = JSON.parse(
    readFileSync(fileURLToPath(new URL("../tests/fixtures/bench-corpus.json", import.meta.url)), "utf8"),
  );
  const supersededIds = new Set(corpus.memories.filter((m) => m.superseded_by !== null).map((m) => m.id));

  const db = createDb(benchDsn);
  // schema.sql's agent_tokens references "user"(id) — a Better Auth table the app
  // image creates via `auth migrate` before npm run migrate. A bench-owned DB has
  // no auth migrations; the shim satisfies the FK (the bench never uses agent_tokens).
  await assertBenchDb(db);
  await db.query('CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY)');
  await runMigrations(db, embeddingDim);
  const embed = createEmbedder({ endpoint, embeddingModel, embeddingDim });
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
  console.log(`seeded ${corpus.entities.length} entities, ${corpus.memories.length} memories, ${corpus.queries.length} queries`);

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
    const armRerank = arm.name === "no-judge" ? undefined : countedRerank;
    const perQuery: { q: Corpus["queries"][number]; recall: number; precision: number; noise: number; ms: number; hits: MemoryHit[] }[] = [];
    for (const q of corpus.queries) {
      const t0 = performance.now();
      const hits = await recall(
        { db: armDb, embed: armEmbed, rerank: armRerank },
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
  }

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
  console.log(`targets      >= ${TARGETS.recallAtK}    >= ${TARGETS.precisionAtK}       <= ${TARGETS.noiseRate}`);
  console.log("arms are ablations of full (\"full minus X\"); fts-only/vector-only keep the judge");
  console.log(`pinned: embeddings=${embeddingModel} dim=${embeddingDim} decision=${decisionEndpoint}` +
    (env.KOSHA_JUDGE_MODEL ? ` judge=${env.KOSHA_JUDGE_MODEL}` : "") +
    (env.KOSHA_LLM_MODEL ? ` llm=${env.KOSHA_LLM_MODEL}` : ""));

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
    targets: TARGETS,
    arms: reports,
  }, null, 2));

  await db.close();
  const leaks = reports.flatMap((r) => r.supersededLeaks);
  if (leaks.length) throw new Error(`superseded memories leaked into results: ${leaks.join(",")}`);
  console.log("bench complete (targets are floors; Phase 2 turns them into gates)");
}

if (import.meta.url === `file://${process.argv[1]}`) void main();
```

Note: the superseded-row insert in `seed` resolves `superseded_by` by content match in SQL — the fixture guarantees unique contents, so this is deterministic.

- [ ] **Step 3: Typecheck and full test suite**

Run: `npm run typecheck && npm test`
Expected: tsc clean (scripts/ is in tsconfig include); all tests pass including the two new files.

- [ ] **Step 4: Smoke run against a bench database**

Create a bench-owned database in a local Postgres container — never the live one. If `kosha-db-1` runs locally (its port is unpublished; `docker exec` works regardless):

```bash
docker exec kosha-db-1 psql -U brain -tAc "select 1 from pg_database where datname='kosha_bench'" | grep -q 1 || docker exec kosha-db-1 createdb -U brain kosha_bench
docker port kosha-db-1   # published port for the DSN; if empty, use the container IP from docker inspect
docker inspect kosha-db-1 --format '{{range .Config.Env}}{{println .}}{{end}}' | grep POSTGRES_PASSWORD
```

Probe the embedding endpoint and use the pinned id (Ground truth: `embeddinggemma-2`, dim 768 — owner-confirmed pin):

```bash
curl -s <embed-endpoint>/v1/models | python3 -c 'import json,sys; print([m["id"] for m in json.load(sys.stdin)["data"]])'
```

Then run (DSN host/port/password from the probes above; the decision endpoint base includes `/v1` and must answer — Ground truth says check `drex.service` if it refuses):

```bash
KOSHA_BENCH_DSN='postgresql://brain:<pw>@127.0.0.1:<port>/kosha_bench' \
KOSHA_ENDPOINT=<embed-endpoint> \
KOSHA_EMBEDDING_MODEL=<served-id> KOSHA_EMBEDDING_DIM=<probed dim> \
KOSHA_DECISION_ENDPOINT=<decision-endpoint>/v1 \
  npm run bench
```

Expected: seed line, a 4-arm report table, pinned-model line, `bench-results/latest.json` written, exit 0. The precision column is expected to miss 0.90 on non-threshold arms — that is the fixture cap documented in the TARGETS comment, and the point of Phase 1; the run must complete and print.

- [ ] **Step 5: Guard checks**

```bash
KOSHA_BENCH_DSN='' npm run bench
# Expected: clear error "KOSHA_BENCH_DSN is required".
KOSHA_BENCH_DSN=postgresql://brain:pw@127.0.0.1:5432/brain \
KOSHA_ENDPOINT=x KOSHA_EMBEDDING_MODEL=x KOSHA_EMBEDDING_DIM=768 KOSHA_DECISION_ENDPOINT=x \
  npm run bench
# Expected: clear refusal "not a bench-owned database" before any DDL.
# (Post-review fix 2f9bad2: strict name allowlist; the old KOSHA_DSN equality
# guard was removed — the name check subsumes it.)
```

Confirm `bench-results/` is ignored: `git status --short` must not list it.

- [ ] **Step 6: Commit**

```bash
git add scripts/bench.ts package.json .gitignore
git commit -m "feat: retrieval bench with ablation arms on synthetic corpus (ZOS-376)"
```

---

### Task 6: CI — bench job on the self-hosted devserver runner

**Files:**
- Create: `.github/workflows/bench.yml`

- [ ] **Step 1: One-time infra setup (run once, BEFORE the workflow merges; record what you did in the workflow PR description)**

With no runner registered, every push to main queues a job that never runs — register first, merge after.

```bash
# a) Register a self-hosted runner on devserver. There is no `gh runner` command:
#    download the actions-runner release archive and run config.sh (or clone the
#    pattern of the existing nandi-gha-runner containers). Registration token:
gh api repos/zosmaai/kosha/actions/runners/registration-token -q .token
#    on devserver:
#    curl -sL <actions-runner-release-url> | tar xz && cd actions-runner
#    ./config.sh --url https://github.com/zosmaai/kosha --token <token> \
#      --name devserver-bench --labels self-hosted,devserver
#    (run it as a service, or inside a container like the existing runners)
# b) Public-repo access: a self-hosted runner only picks up public-repo workflows
#    when its runner group allows public repositories (org Settings → Actions →
#    Runners → runner group → Public). Verify before relying on the job.
# c) Bench database on devserver (separate from the live `brain` database):
ssh zosma@devserver "docker exec company-brain-db psql -U brain -tAc \"select 1 from pg_database where datname='kosha_bench'\" | grep -q 1 || docker exec company-brain-db createdb -U brain kosha_bench"
# d) Reachability FROM INSIDE the runner — the existing devserver runners are
#    containers, so the host's network view is not the runner's:
ssh zosma@devserver 'docker exec <runner-container> sh -c "pg_isready -h <db-host> -p <port> && curl -sm5 <embed-endpoint>/v1/models | head -c 120"'
# e) Repo secrets (maintainer creates; bench job fails fast without them):
#    KOSHA_BENCH_DSN, KOSHA_ENDPOINT, KOSHA_EMBEDDING_MODEL, KOSHA_EMBEDDING_DIM,
#    KOSHA_DECISION_ENDPOINT (base includes /v1), KOSHA_LLM_MODEL + KOSHA_JUDGE_MODEL
#    (optional, recorded only).
#    gh secret set KOSHA_BENCH_DSN -R zosmaai/kosha   (etc.)
```

- [ ] **Step 2: Write the workflow**

Create `.github/workflows/bench.yml`:

```yaml
name: bench

# A3 retrieval bench — ablation arms on the synthetic corpus (tests/fixtures/bench-corpus.json).
#
# SECURITY (public repo): triggers are push-to-main + workflow_dispatch ONLY. Fork code
# reaches this self-hosted runner only when a maintainer pushes a reviewed commit or
# dispatches. NEVER add a pull_request trigger without also enabling GitHub's "require
# approval for all outside collaborators" setting — the default only stops first-time
# contributors, and a fork PR would run arbitrary code on devserver (tailnet credentials
# and secrets live there). GH-hosted runners cannot reach the tailnet embedding endpoint.
on:
  push:
    branches: [main]
  workflow_dispatch:

jobs:
  bench:
    runs-on: [self-hosted, devserver]   # verify against Step 1a; adjust the label to the registered one
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - run: npm run bench
        env:
          KOSHA_BENCH_DSN: ${{ secrets.KOSHA_BENCH_DSN }}
          KOSHA_ENDPOINT: ${{ secrets.KOSHA_ENDPOINT }}
          KOSHA_EMBEDDING_MODEL: ${{ secrets.KOSHA_EMBEDDING_MODEL }}
          KOSHA_EMBEDDING_DIM: ${{ secrets.KOSHA_EMBEDDING_DIM }}
          KOSHA_DECISION_ENDPOINT: ${{ secrets.KOSHA_DECISION_ENDPOINT }}
          KOSHA_LLM_MODEL: ${{ secrets.KOSHA_LLM_MODEL }}
          KOSHA_JUDGE_MODEL: ${{ secrets.KOSHA_JUDGE_MODEL }}
      - uses: actions/upload-artifact@v4
        with:
          name: bench-results
          path: bench-results/latest.json
```

- [ ] **Step 3: Validate the YAML and triggers**

```bash
python3 -c "import yaml; yaml.safe_load(open('.github/workflows/bench.yml'))" && echo yaml-ok
gh api repos/zosmaai/kosha/actions/workflows --jq '.workflows[] | select(.path | contains("bench"))' 2>/dev/null || echo "workflow not registered until pushed"
```

Expected: `yaml-ok`. (The workflow only registers on GitHub after push; do not push from this task — branch push happens with the phase finish.)

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/bench.yml
git commit -m "ci: bench job on self-hosted devserver runner (push-main + dispatch only)"
```

---

## Phase exit criteria (verify before handing off)

- [ ] `npm test` and `npm run typecheck` green; no existing test touched.
- [ ] `src/recall.ts` and all runtime code unchanged (`git diff main --stat -- src/ web/src/lib/ web/src/app/` shows nothing except nothing — the only src-adjacent additions are `scripts/` + `tests/`).
- [ ] `docs/recall-audit.md` committed; privacy grep clean; no real corpus content anywhere in the repo (`git log -p --since=<phase start> | grep` spot-check for worksheet strings).
- [ ] `npm run bench` completes on the synthetic corpus with the 4-arm report printed (locally or on devserver).
- [ ] Workflow file committed with push-main + workflow_dispatch triggers only; no pull_request trigger.
- [ ] Runner registered, runner group allows public repos, and reachable from inside the runner (Task 6 Step 1) — before the workflow merge.
- [ ] `bench-results/` untracked.

**Phase boundary health:** this phase adds zero runtime behavior change. Existing tests green. The bench is additive tooling. The live system is untouched (audit is read-only; bench uses a separate database). Phase 2 plans the actual recall fix against the documented failure modes and turns the bench targets into gates.

**Out of scope (do not build):** score threshold, fusion-weight changes, reranker wiring into the MCP path, remember-side work — all Phase 2/3. Merging `phase-1-recall-audit-bench` into main uses /skill:finishing-a-development-branch and is not part of this plan.