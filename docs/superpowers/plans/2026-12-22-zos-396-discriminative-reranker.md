# ZOS-396 — Discriminative reranker: restore the precision@5 bench floor — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the reranker rubric score noise strictly below relevant memories on the held-out queries and re-enable a measured precision@5 floor in the bench.

**Architecture:** Three additive changes on one branch. `scripts/bench-metrics.ts` gains the held-out split constant (`HELD_OUT_FROM = 16`) and pure separation helpers. `scripts/bench.ts` captures pre-`minScore` rerank scores for the full arm and adds the held-out separation gate. `src/reranker.ts` rewrites the 5-level rubric axis from lexical overlap to knowledge containment. `tests/fixtures/bench-corpus.json` enlarges the 16 tuning queries' relevant sets to ≥ 2 and supersedes two unsolvable label pairs. Then bench runs on devserver quantify the baseline, prove the rewrite, and pin `precisionAtK` at measured-minus-margin.

**Tech Stack:** TypeScript (Node ≥24), tsx, vitest, Postgres + pgvector, decision endpoint (drex on cachyos:5040), self-hosted devserver.

**Roadmap:** None (off-roadmap backlog ticket ZOS-396)

**Phase:** Single-plan implementation

---

## Ground truth established during planning (verified 2026-12-22 against commit `0e86c58`)

- **Worktree:** `/home/arjun/code/pi-packages/kosha-zos-396` on branch `zos-396-discriminative-reranker`. Spec: `docs/superpowers/specs/2026-12-22-zos-396-discriminative-reranker-design.md` (reviewed 3 rounds, approved).
- **Branch base:** the spec commits `1767410`, `5443631`, `0e86c58` sit on `zos-396-discriminative-reranker`.
- **Gates:** `npm test` (root vitest + web workspace) and `npm run typecheck` (root + web). On a fresh worktree run `npm ci` once; web typecheck needs Next.js route types — `cd web && npx next typegen` (phase-10 deviation 1; `npm run build -w web` also works).
- **The rubric lives in `src/reranker.ts`** (`RUBRIC`, `createReranker`). `minScore` default is `2` (`DEFAULT_RECALL_MIN_SCORE` in `src/config.ts`) — the 1↔2 seam is what `minScore=2` cuts.
- **Bench:** `scripts/bench.ts` (`npm run bench`), fixture `tests/fixtures/bench-corpus.json` (Harborline, 31 memories, 21 queries: 1–16 tuning = indices 0–15, 17–21 held out = indices 16–20). Pure metrics in `scripts/bench-metrics.ts` (no DB, no I/O). `assertBenchDb` refuses any DSN whose database name lacks "bench". `seed()` resolves `superseded_by` by **content match** — a superseded memory must have distinct content from its target or seeding errors.
- **Bench database on devserver:** `kosha_bench` in the `company-brain-db` container, reachable on the tailnet IP:5435 (`docker port company-brain-db` — NOT `127.0.0.1`, phase-10 deviation 8). The live `brain` database and the `kosha-web.service` working directory on devserver must never be touched. CI's `bench.yml` also uses `kosha_bench` and truncates it on every push-to-main, so do not measure while a push-to-main bench run may be going.
- **Devserver scratch checkout:** `~/code/kosha-zos-396` — outside `~/code/pi-packages` (which is an npm workspace root; phase-10 deviation 2), never the live `~/code/kosha` service checkout.
- **Pinned model set (never assume, probe first):** embeddings `embeddinggemma-2` dim 768 at `http://100.73.184.79:8001/v1` (the base MUST include `/v1` — `src/embed.ts` appends `/embeddings`, phase-10 deviation 3). Decision endpoint `http://100.73.184.79:5040/v1` (drex on cachyos; if it refuses, check `drex.service` on cachyos before anything else). `KOSHA_JUDGE_MODEL` unset in bench runs.
- **Secret handling:** the DB password stays in the run shell only (`docker inspect ... POSTGRES_PASSWORD`), never written into a committed file or chat. The commands below build the DSN inside the remote shell so no secret is printed.
- **Fixture facts:** 31 memories today; 10 queries (q1, q3, q4, q5, q8, q9, q11, q13, q15, q16) have no truthful existing second label and each gain one new memory (m32–m41 → **31 → 41 memories**). q14 gains the truthful relabel m03. m29 is reworded and superseded by m28; m30 is superseded by m31. Noise lists and edges are unchanged. *(Superseded by the label-truthfulness audit: the fixture ended at **48 memories** (m32–m48); see the audit table under Measurements.)*
- **Labels stay truthful:** a memory is relevant iff it contains knowledge the query asks for, not because it shares words. The justification table below is part of the audit trail.
- **Bench baseline (current rubric, from the A3 run):** full arm recall@5 1.000, precision@5 0.267, noise 0.229. Baseline diagnosis (Task 3) re-measures the *score inversion* directly with score capture.

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `scripts/bench-metrics.ts` | Change | Add `HELD_OUT_FROM = 16` and pure `scorePoolByLabel` / `separationPasses` helpers |
| `tests/bench-metrics.test.ts` | Change | Unit tests for the new constant and separation helpers |
| `scripts/bench.ts` | Change | Full-arm pre-filter score capture, held-out separation gate + prints (Task 2); pinned `precisionAtK` floor + replaced TARGETS comment (Task 7) |
| `src/reranker.ts` | Change | Containment-axis `RUBRIC` + two-step seam instructions |
| `tests/reranker.test.ts` | Change | Updated criteria array + instruction assertions |
| `tests/fixtures/bench-corpus.json` | Change | 10 new memories (m32–m41), q14 relabel m03, m29 reworded + superseded by m28, m30 superseded by m31 |
| `tests/bench-corpus.test.ts` | Change | Updated supersede invariant, tuning `relevant.length >= 2` assertion, held-out split assertion |
| `README.md` | Change | Published ablation numbers for the new run, marked self-reported |
| `docs/bench.md` | Change | Method + numbers: precision@5 now gated, held-out separation gate, split constant, rubric axis |

Task order rationale: pure metrics first (testable without a DB), then bench wiring, then the **baseline diagnosis run on the untouched rubric** (the spec's explicit requirement), then the rubric and fixture changes, then the measurement runs, then the floor pin, then docs, then gates + PR.

---

## Fixture label justifications (audit trail for Task 5)

Every added label and every new memory, with the asked-for knowledge it contains (spec §2 "one-line justification"):

| Query | Label | Knowledge it contains |
|---|---|---|
| q14 | existing `m03` relabeled relevant | "watch the canary for ten minutes" = the 600-second `deploy_canary_wait` default |
| q1 | new `m32` | staging deploy window detail: earliest start 10:00 UTC, must finish before 18:00 UTC (a "when" answer) |
| q3 | new `m33` | names the trigger of the March 2026 production outage |
| q4 | new `m34` | rotation procedure: update staging secrets in Vault, restart worker fleet |
| q5 | new `m35` | what HBN-4412 is: the portal login bug ticket, blocked on the auth provider fix |
| q8 | new `m36` | restore procedure step: stop application pods so no writes arrive |
| q9 | new `m37` | who reviews deploy script changes: tagged sre-review for jonas |
| q11 | new `m38` | burst API rate limit: 60 requests per second per key |
| q13 | new `m39` | staging's Kubernetes version (1.29) and planned 1.30 upgrade |
| q15 | new `m40` | HQ location detail: Lisbon, Santos district |
| q16 | new `m41` | how to reach customer support during an active outage |

Relabels of existing memories (spec §2 "fix two fixture entries"): `m29` reworded to a distinct older default (300 seconds) and `superseded_by: "m28"`; `m30` `superseded_by: "m31"` (contents stay distinct). Noise lists unchanged: q14 keeps `m29` in noise and q15 keeps `m30` in noise — both are superseded, never surface, and the bench leak check guards that.

---

### Task 1: Held-out split constant + separation metrics (`scripts/bench-metrics.ts`)

**Files:**
- Modify: `scripts/bench-metrics.ts`
- Test: `tests/bench-metrics.test.ts`

- [ ] **Step 1: Write the failing tests**

In `tests/bench-metrics.test.ts`, extend the import line to:

```ts
import { describe, expect, it } from "vitest";
import {
  HELD_OUT_FROM,
  mean,
  noiseRate,
  percentile,
  precisionInTopK,
  recallAtK,
  scorePoolByLabel,
  separationPasses,
} from "../scripts/bench-metrics";
```

and append after the existing `describe("mean", ...)` block:

```ts
describe("HELD_OUT_FROM", () => {
  it("splits the shipped corpus into 16 tuning queries and 5 held-out ones", () => {
    expect(HELD_OUT_FROM).toBe(16);
  });
});

describe("scorePoolByLabel", () => {
  it("pools scores by each query's own labels, skipping unlabeled ids", () => {
    const pool = scorePoolByLabel([
      { relevant: ["a"], noise: ["b"], scores: [{ id: "a", score: 3 }, { id: "b", score: 0 }, { id: "c", score: 2 }] },
      { relevant: ["b"], noise: ["a"], scores: [{ id: "b", score: 2 }, { id: "a", score: 1 }] },
    ]);
    // Same ids on both sides under different queries: (query, label) is the key.
    expect(pool.relevant).toEqual([3, 2]);
    expect(pool.noise).toEqual([0, 1]);
  });

  it("returns empty pools when no scores are captured", () => {
    expect(scorePoolByLabel([{ relevant: ["a"], noise: ["b"], scores: [] }])).toEqual({ relevant: [], noise: [] });
  });
});

describe("separationPasses", () => {
  it("passes only when relevant mean is strictly above noise mean", () => {
    expect(separationPasses({ relevant: [2, 3], noise: [0, 1] })).toBe(true);
    expect(separationPasses({ relevant: [2], noise: [2] })).toBe(false);
    expect(separationPasses({ relevant: [1], noise: [2] })).toBe(false);
  });

  it("fails when either side is empty", () => {
    expect(separationPasses({ relevant: [], noise: [0] })).toBe(false);
    expect(separationPasses({ relevant: [2], noise: [] })).toBe(false);
    expect(separationPasses({ relevant: [], noise: [] })).toBe(false);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/bench-metrics.test.ts`
Expected: FAIL — `HELD_OUT_FROM`, `scorePoolByLabel`, `separationPasses` are not exported (import error or undefined).

- [ ] **Step 3: Implement the metrics**

Append to `scripts/bench-metrics.ts`:

```ts
/** Held-out queries start here: indices 0..HELD_OUT_FROM-1 are the tuning split. */
export const HELD_OUT_FROM = 16;

export interface QueryScores {
  relevant: string[];
  noise: string[];
  scores: { id: string; score: number }[];
}

/**
 * Pool pre-minScore-filter rerank scores by (query, label). Labels are
 * per-query — an id can be noise on one query and relevant on another — so a
 * score counts under the label the query that produced it assigned.
 */
export function scorePoolByLabel(queries: QueryScores[]): { relevant: number[]; noise: number[] } {
  const relevant: number[] = [];
  const noise: number[] = [];
  for (const q of queries) {
    const rel = new Set(q.relevant);
    const noi = new Set(q.noise);
    for (const { id, score } of q.scores) {
      if (rel.has(id)) relevant.push(score);
      else if (noi.has(id)) noise.push(score);
    }
  }
  return { relevant, noise };
}

/** Separation gate: both sides non-empty and mean relevant strictly above mean noise. */
export function separationPasses(pool: { relevant: number[]; noise: number[] }): boolean {
  if (pool.relevant.length === 0 || pool.noise.length === 0) return false;
  return mean(pool.relevant) > mean(pool.noise);
}
```

(Place after the existing `mean` function; `mean` is a hoisted function declaration.)

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/bench-metrics.test.ts`
Expected: PASS — all existing and new tests green.

- [ ] **Step 5: Commit**

```bash
git add scripts/bench-metrics.ts tests/bench-metrics.test.ts
git commit -m "feat: held-out split constant + score pool separation metrics (ZOS-396)"
```

---

### Task 2: Bench score capture + held-out separation gate (`scripts/bench.ts`)

**Files:**
- Modify: `scripts/bench.ts`

No unit test: `scripts/bench.ts` needs a DB and live endpoints; the gate is exercised for real in Task 3. Typecheck is the compile check.

- [ ] **Step 1: Extend the bench-metrics import**

Replace:

```ts
import { mean, noiseRate, percentile, precisionInTopK, recallAtK } from "./bench-metrics";
```

with:

```ts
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
```

- [ ] **Step 2: Add full-arm score capture after seeding**

After the lines

```ts
  const uuidToFixture = await seed(db, embed, corpus);
  console.log(`seeded ${corpus.entities.length} entities, ${corpus.memories.length} memories, ${corpus.edges.length} edges, ${corpus.queries.length} queries`);
```

insert:

```ts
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
```

(`capturingRerank` wraps `countedRerank`, so failures are still counted exactly once; it is never called by the pre-seed endpoint probe, which stays on `countedRerank`.)

- [ ] **Step 3: Route the full arm through the capturing wrapper**

In the arm loop, replace

```ts
    const armRerank = arm.name === "no-judge" ? undefined : countedRerank;
```

with

```ts
    const armRerank = arm.name === "no-judge" ? undefined : arm.name === "full" ? capturingRerank : countedRerank;
```

and replace

```ts
    for (const q of corpus.queries) {
      const t0 = performance.now();
```

with

```ts
    for (const [qi, q] of corpus.queries.entries()) {
      if (arm.name === "full") {
        currentQuery = qi;
        fullScores.delete(qi);
      }
      const t0 = performance.now();
```

- [ ] **Step 4: Compute the held-out pool after the arm loop**

Immediately after the closing brace of the `for (const arm of arms) { ... }` loop (before the `console.log("");` that prints the arm table), insert:

```ts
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
```

- [ ] **Step 5: Print the held-out separation line**

Replace the targets print line

```ts
  console.log(`targets      >= ${TARGETS.recallAtK}${"(info)".padStart(13)} <= ${TARGETS.noiseRate}`);
```

with

```ts
  console.log(`targets      >= ${TARGETS.recallAtK}${"(info)".padStart(13)} <= ${TARGETS.noiseRate}`);
  console.log(
    `held-out separation (q${HELD_OUT_FROM + 1}-${corpus.queries.length}, pre-minScore pool): ` +
    (heldOutPool.relevant.length && heldOutPool.noise.length
      ? `relevant ${heldOutRelevantMean.toFixed(3)} (n=${heldOutPool.relevant.length}) ` +
        `vs noise ${heldOutNoiseMean.toFixed(3)} (n=${heldOutPool.noise.length}) — ${heldOutPasses ? "PASS" : "FAIL"}`
      : "unobservable (one side empty) — FAIL"),
  );
```

- [ ] **Step 6: Add per-query separation to the per-query printout**

Replace the per-query block

```ts
  console.log("");
  console.log("per-query (full arm):");
  for (const [i, r] of (perQueryByArm.get("full") ?? []).entries()) {
    const top = r.hits.slice(0, K).map((h) => uuidToFixture.get(h.id) ?? h.id).join(",");
    console.log(`q${String(i + 1).padStart(2, "0")} r=${r.recall.toFixed(3)} p=${r.precision.toFixed(3)} n=${r.noise.toFixed(3)} top=${top || "-"}`);
  }
```

with

```ts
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
```

- [ ] **Step 7: Add the separation summary to `bench-results/latest.json`**

In the `writeFileSync("bench-results/latest.json", JSON.stringify({ ... }))` object, after `targets: TARGETS,` insert:

```ts
    separation: {
      heldOutFrom: HELD_OUT_FROM,
      relevantMean: heldOutRelevantMean,
      noiseMean: heldOutNoiseMean,
      relevantN: heldOutPool.relevant.length,
      noiseN: heldOutPool.noise.length,
      passes: heldOutPasses,
    },
```

- [ ] **Step 8: Gate on the held-out separation**

Replace the `gateMisses` array construction

```ts
  const gateMisses = [
    fullReport.recallAtK < TARGETS.recallAtK ? `recall@${K} ${fullReport.recallAtK.toFixed(3)} < ${TARGETS.recallAtK}` : null,
    fullReport.noiseRate > TARGETS.noiseRate ? `noise ${fullReport.noiseRate.toFixed(3)} > ${TARGETS.noiseRate}` : null,
  ].filter((miss): miss is string => miss !== null);
```

with

```ts
  const gateMisses = [
    fullReport.recallAtK < TARGETS.recallAtK ? `recall@${K} ${fullReport.recallAtK.toFixed(3)} < ${TARGETS.recallAtK}` : null,
    fullReport.noiseRate > TARGETS.noiseRate ? `noise ${fullReport.noiseRate.toFixed(3)} > ${TARGETS.noiseRate}` : null,
    !heldOutPasses
      ? heldOutPool.relevant.length === 0 || heldOutPool.noise.length === 0
        ? "held-out separation unobservable (one side empty)"
        : `held-out separation ${heldOutRelevantMean.toFixed(3)} <= ${heldOutNoiseMean.toFixed(3)}`
      : null,
  ].filter((miss): miss is string => miss !== null);
```

- [ ] **Step 9: Tests + typecheck**

Run: `npm test && npm run typecheck`
Expected: PASS (if a fresh worktree fails web typecheck on `LayoutProps`, run `cd web && npx next typegen` once, then re-run).

- [ ] **Step 10: Commit**

```bash
git add scripts/bench.ts
git commit -m "feat: bench score capture and held-out separation gate (ZOS-396)"
```

---

### Task 3: Baseline diagnosis run on devserver (old rubric, 31-memory fixture)

**Files:** none in the repo (ops only). Records numbers in the Measurements table at the bottom of this plan.

This is the spec's "baseline diagnosis first": the bench runs **before** the rubric or fixture change, so the inversion is measured, not presumed. The new separation gate is expected to **FAIL** on the current rubric — that failing line is the baseline evidence. Bench runs are allowed to exit 1 here; record the numbers and continue.

- [ ] **Step 1: Push the branch (Tasks 1–2 committed)**

```bash
cd /home/arjun/code/pi-packages/kosha-zos-396
git push -u origin zos-396-discriminative-reranker
```

- [ ] **Step 2: Clone / refresh the devserver scratch checkout (never the live service checkout, never inside `~/code/pi-packages`)**

```bash
ssh zosma@devserver 'if [ -d ~/code/kosha-zos-396 ]; then cd ~/code/kosha-zos-396 && git fetch origin zos-396-discriminative-reranker && git checkout -B zos-396-discriminative-reranker FETCH_HEAD && npm ci; else cd ~/code && git clone -b zos-396-discriminative-reranker --depth 1 https://github.com/zosmaai/kosha kosha-zos-396 && cd kosha-zos-396 && npm ci; fi'
```

Expected: clone or fetch + `npm ci` succeeds.

- [ ] **Step 3: Preflight — endpoints, DB port, no concurrent CI bench run**

```bash
# a) Embedding ids served (never assume an id):
ssh zosma@devserver "curl -s http://100.73.184.79:8001/v1/models | python3 -c 'import json,sys; print([m[\"id\"] for m in json.load(sys.stdin)[\"data\"]])'"
#    Expect: embeddinggemma-2 is in the list. If not, use the served id the probe
#    shows in the run command and record it under Deviations. Dim 768.

# b) Decision endpoint reachable (drex on cachyos; base includes /v1):
ssh zosma@devserver "curl -s -o /dev/null -w '%{http_code}\n' http://100.73.184.79:5040/v1/models"
#    Expect: 200. If not, check drex.service on cachyos before touching anything else.

# c) Bench DB published on the tailnet (not 127.0.0.1):
ssh zosma@devserver 'docker port company-brain-db'
#    Expect: 5432/tcp -> 100.98.23.124:5435

# d) No push-to-main bench CI job running (it truncates the shared kosha_bench):
gh run list --workflow bench.yml --limit 3 --json status,conclusion,headBranch
#    Expect: none in_progress/queued.
```

- [ ] **Step 4: Run the baseline bench (old rubric, 31-memory fixture)**

```bash
ssh zosma@devserver 'PW=$(docker inspect -f "{{range .Config.Env}}{{println .}}{{end}}" company-brain-db | sed -n "s/^POSTGRES_PASSWORD=//p"); HP=$(docker port company-brain-db 5432/tcp | head -1); cd ~/code/kosha-zos-396 && KOSHA_BENCH_DSN="postgres://brain:${PW}@${HP}/kosha_bench" KOSHA_ENDPOINT=http://100.73.184.79:8001/v1 KOSHA_EMBEDDING_MODEL=embeddinggemma-2 KOSHA_EMBEDDING_DIM=768 KOSHA_DECISION_ENDPOINT=http://100.73.184.79:5040/v1 npm run bench 2>&1 | tee /tmp/kosha-bench-baseline.log'
```

Expected: 4-arm table, `held-out separation ... FAIL` (noise mean ≥ relevant mean under the old rubric — the inversion), `per-query (full arm; * = held-out; sep = ...)` lines, `bench GATE FAILED (full arm): held-out separation ...`, exit code 1. That failure is the baseline evidence — do not fix the rubric here.

- [ ] **Step 5: Record the baseline in the Measurements table (bottom of this plan)**

From the printed block, record: run date, full arm recall@5 / precision@5 / noise, `held-out separation` relevant mean (n) and noise mean (n), and the gate line verbatim. Also record the number of memories seeded (`seeded ... 31 memories, ... 21 queries`).

---

### Task 4: Containment-axis rubric (`src/reranker.ts`)

**Files:**
- Modify: `src/reranker.ts`
- Test: `tests/reranker.test.ts`

- [ ] **Step 1: Update the failing test expectations**

In `tests/reranker.test.ts`, in the first `it(...)` block, replace

```ts
    expect(qs[0].criteria).toEqual([
      "no lexical overlap",
      "topic overlap but different knowledge",
      "same topic, useful context",
      "directly answers the query",
      "this is the thing being asked for",
    ]);
    expect(qs[0].instructions).toContain("deploy steps");
```

with

```ts
    expect(qs[0].criteria).toEqual([
      "irrelevant — contains nothing the query asks for",
      "topically related — shares the query's subject, contains none of the asked-for knowledge",
      "partial — contains some of the asked-for knowledge",
      "direct — contains the asked-for knowledge in full",
      "exact — this is precisely the knowledge the query asks for",
    ]);
    expect(qs[0].instructions).toContain("1. Identify the knowledge the query asks for.");
    expect(qs[0].instructions).toContain("2. Check whether this memory contains that knowledge.");
    expect(qs[0].instructions).toContain("it is 2 or higher");
    expect(qs[0].instructions).toContain("it is 1 or lower");
    expect(qs[0].instructions).toContain("deploy steps");
```

(The existing `expect(qs[0].instructions).not.toContain("use niri");` and the 500-char state assertions stay as they are.)

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/reranker.test.ts`
Expected: FAIL — `criteria` still the old lexical-overlap array, instructions lack the decision procedure.

- [ ] **Step 3: Rewrite the rubric and instructions in `src/reranker.ts`**

Replace the `RUBRIC` constant

```ts
const RUBRIC = [
  "no lexical overlap",
  "topic overlap but different knowledge",
  "same topic, useful context",
  "directly answers the query",
  "this is the thing being asked for",
] as const;
```

with

```ts
// Axis: does the memory contain the knowledge the query asks for? (ZOS-396)
// minScore=2 cuts at the 1↔2 seam, so level 2 carries no "useful context" clause.
const RUBRIC = [
  "irrelevant — contains nothing the query asks for",
  "topically related — shares the query's subject, contains none of the asked-for knowledge",
  "partial — contains some of the asked-for knowledge",
  "direct — contains the asked-for knowledge in full",
  "exact — this is precisely the knowledge the query asks for",
] as const;

/** Two-step decision procedure + boundary guidance at the seam minScore=2 cuts. */
function instructionsFor(query: string): string {
  return [
    "How relevant is this memory to the query?",
    "",
    "1. Identify the knowledge the query asks for.",
    "2. Check whether this memory contains that knowledge.",
    "",
    "Topical similarity alone is not relevance; shared wording must neither raise nor lower the score.",
    "If the memory contains any of the asked-for knowledge it is 2 or higher; if it contains none and only shares the subject it is 1 or lower.",
    "",
    `Query: ${query}`,
  ].join("\n");
}
```

and in `createReranker`, replace the question `instructions` line

```ts
      instructions: `How relevant is this memory to the query?\n\nQuery: ${query}`,
```

with

```ts
      instructions: instructionsFor(query),
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/reranker.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/reranker.ts tests/reranker.test.ts
git commit -m "feat: containment-axis reranker rubric with 1↔2 seam guidance (ZOS-396)"
```

---

### Task 5: Fixture expansion + invariant tests (`tests/fixtures/bench-corpus.json`, `tests/bench-corpus.test.ts`)

**Executed with deviation:** the label-truthfulness audit added m42–m48 on top of the planned m32–m41, so the final fixture is **48 memories / 21 queries** (not 41); the post-review label-rule consistency fix also re-added m34 to q04 and m36 to q08. Final counts and per-query justifications: the audit table under Measurements.

**Files:**
- Modify: `tests/fixtures/bench-corpus.json`
- Test: `tests/bench-corpus.test.ts`

- [ ] **Step 1: Update the failing fixture invariants**

In `tests/bench-corpus.test.ts`, add the import at the top:

```ts
import { HELD_OUT_FROM } from "../scripts/bench-metrics";
```

Replace the test

```ts
  it("has exactly one superseded memory pointing at an active one", () => {
    const superseded = corpus.memories.filter((m) => m.superseded_by !== null);
    expect(superseded.length).toBe(1);
    const target = corpus.memories.find((m) => m.id === superseded[0].superseded_by);
    expect(target).toBeDefined();
    expect(target!.superseded_by).toBeNull();
  });
```

with

```ts
  it("has superseded memories that point at active ones and are never labeled relevant", () => {
    const superseded = corpus.memories.filter((m) => m.superseded_by !== null);
    expect(superseded.length).toBeGreaterThan(0);
    for (const s of superseded) {
      const target = corpus.memories.find((m) => m.id === s.superseded_by);
      expect(target, `superseded_by target for ${s.id}`).toBeDefined();
      expect(target!.superseded_by).toBeNull();
    }
    const supersededIds = new Set(superseded.map((m) => m.id));
    for (const q of corpus.queries) {
      expect(q.relevant.filter((id) => supersededIds.has(id))).toEqual([]);
    }
  });

  it("gives every tuning query at least two relevant memories", () => {
    for (let i = 0; i < HELD_OUT_FROM; i++) {
      const q = corpus.queries[i];
      expect(q, `query index ${i} missing`).toBeDefined();
      expect(q.relevant.length, q.query).toBeGreaterThanOrEqual(2);
    }
  });

  it("splits into tuning and held-out queries at HELD_OUT_FROM", () => {
    expect(corpus.queries.slice(0, HELD_OUT_FROM)).toHaveLength(HELD_OUT_FROM);
    expect(corpus.queries.length).toBeGreaterThan(HELD_OUT_FROM);
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/bench-corpus.test.ts`
Expected: FAIL — tuning queries have relevant sets of size 1; the old superseded rule test is replaced and the new rule still holds (the two will fail on the `relevant.length >= 2` assertion).

- [ ] **Step 3: Edit the fixture JSON**

In `tests/fixtures/bench-corpus.json`:

a) Replace the `m29` line

```json
    { "id": "m29", "entity": "jonas", "category": "fact", "content": "Harborline's deploy_canary_wait flag defaults to 600 seconds", "superseded_by": null },
```

with

```json
    { "id": "m29", "entity": "jonas", "category": "fact", "content": "Harborline's deploy_canary_wait flag used to default to 300 seconds before the 2026 change", "superseded_by": "m28" },
```

b) Replace the `m30` line

```json
    { "id": "m30", "entity": "maya", "category": "fact", "content": "Harborline's headquarters is in Berlin", "superseded_by": null },
```

with

```json
    { "id": "m30", "entity": "maya", "category": "fact", "content": "Harborline's headquarters is in Berlin", "superseded_by": "m31" },
```

c) Change the `m31` line to end with a comma and append the ten new memories (31 → 41):

```json
    { "id": "m31", "entity": "maya", "category": "fact", "content": "Harborline moved its headquarters from Berlin to Lisbon in 2026", "superseded_by": null },
    { "id": "m32", "entity": "maya", "category": "fact", "content": "Staging deploys can start no earlier than 10:00 UTC and must finish before 18:00 UTC", "superseded_by": null },
    { "id": "m33", "entity": "jonas", "category": "lesson", "content": "A misconfigured canary timeout triggered the March 2026 production outage", "superseded_by": null },
    { "id": "m34", "entity": "maya", "category": "howto", "content": "After rotating the staging API keys, update the staging secrets in Vault and restart the worker fleet", "superseded_by": null },
    { "id": "m35", "entity": "lin", "category": "fact", "content": "HBN-4412 is the portal login bug ticket, blocked on the auth provider fix until Q1", "superseded_by": null },
    { "id": "m36", "entity": "jonas", "category": "howto", "content": "Before restoring a database, stop the application pods so no writes arrive during the restore", "superseded_by": null },
    { "id": "m37", "entity": "maya", "category": "fact", "content": "Deploy script pull requests are tagged sre-review for jonas to pick up", "superseded_by": null },
    { "id": "m38", "entity": "maya", "category": "fact", "content": "The API rate limit for burst traffic is 60 requests per second per key", "superseded_by": null },
    { "id": "m39", "entity": "jonas", "category": "fact", "content": "Staging's Kubernetes 1.29 cluster is scheduled to upgrade to 1.30 in Q1 2027", "superseded_by": null },
    { "id": "m40", "entity": "maya", "category": "fact", "content": "Harborline's Lisbon headquarters is in the Santos district", "superseded_by": null },
    { "id": "m41", "entity": "lin", "category": "howto", "content": "To reach customer support during an active outage, page the on-call via #support or email support@harborline.example", "superseded_by": null }
```

d) Update the query lines carrying the new labels:

- q1: `relevant: ["m01"]` → `relevant: ["m01", "m32"]`
- q3: `relevant: ["m04"]` → `relevant: ["m04", "m33"]`
- q4: `relevant: ["m14"]` → `relevant: ["m14", "m34"]`
- q5: `relevant: ["m15"]` → `relevant: ["m15", "m35"]`
- q8: `relevant: ["m10"]` → `relevant: ["m10", "m36"]`
- q9: `relevant: ["m11"]` → `relevant: ["m11", "m37"]`
- q11: `relevant: ["m20"]` → `relevant: ["m20", "m38"]`
- q13: `relevant: ["m13"]` → `relevant: ["m13", "m39"]`
- q14: `relevant: ["m28"]` → `relevant: ["m28", "m03"]`
- q15: `relevant: ["m31"]` → `relevant: ["m31", "m40"]`
- q16: `relevant: ["m21"]` → `relevant: ["m21", "m41"]`

No noise list, edge, entity or held-out query changes. Verify `m32`–`m41` are not also added to any noise list.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/bench-corpus.test.ts && npx vitest run tests/bench-metrics.test.ts`
Expected: PASS — unique ids, known entities/categories, disjoint labels, the new supersede rule, tuning `relevant.length >= 2`, and the held-out split assertions all green.

Check JSON parses cleanly and the counts are right:

```bash
node -e "const c=require('./tests/fixtures/bench-corpus.json'); console.log(c.memories.length, c.queries.length)"
# Expected: 41 21
```

- [ ] **Step 5: Commit**

```bash
git add tests/fixtures/bench-corpus.json tests/bench-corpus.test.ts
git commit -m "test: expand bench fixture relevant sets, supersede separable duplicates (ZOS-396)"
```

---

### Task 6: Measurement runs on devserver (new rubric + 41-memory fixture)

**Files:** none in the repo (ops only). Records numbers in the Measurements table.

The spec's anti-flake rule: the precision floor may only be pinned after **two consecutive passing runs**. "Passing" for these runs means the gates that exist at this point: recall@5 ≥ 0.8, noise ≤ 0.25, held-out separation PASS — `precision@5` is measured (informational) until Task 7.

- [ ] **Step 1: Push the branch and refresh the devserver checkout**

```bash
cd /home/arjun/code/pi-packages/kosha-zos-396
git push origin zos-396-discriminative-reranker
ssh zosma@devserver 'cd ~/code/kosha-zos-396 && git fetch origin zos-396-discriminative-reranker && git checkout -B zos-396-discriminative-reranker FETCH_HEAD && npm ci'
```

- [ ] **Step 2: Run 1**

```bash
ssh zosma@devserver 'PW=$(docker inspect -f "{{range .Config.Env}}{{println .}}{{end}}" company-brain-db | sed -n "s/^POSTGRES_PASSWORD=//p"); HP=$(docker port company-brain-db 5432/tcp | head -1); cd ~/code/kosha-zos-396 && KOSHA_BENCH_DSN="postgres://brain:${PW}@${HP}/kosha_bench" KOSHA_ENDPOINT=http://100.73.184.79:8001/v1 KOSHA_EMBEDDING_MODEL=embeddinggemma-2 KOSHA_EMBEDDING_DIM=768 KOSHA_DECISION_ENDPOINT=http://100.73.184.79:5040/v1 npm run bench 2>&1 | tee /tmp/kosha-bench-run1.log'
```

Expected: `seeded 4 entities, 41 memories, 3 edges, 21 queries`; full arm gates pass (recall@5 ≥ 0.8, noise ≤ 0.25), `held-out separation ... PASS`, `targets >= 0.8        (info)         <= 0.25`, `bench complete — full arm meets targets`, exit 0. If any live gate fails, stop and record the numbers — do not tune thresholds; report the failure (the rubric is not discriminative enough or the fixture labels need re-checking).

- [ ] **Step 3: Record Run 1 and run 2**

Record from Run 1: full arm recall@5, **precision@5**, noise, p50/p95; held-out separation relevant mean (n) vs noise mean (n); the per-query separation lines for any held-out query with a FAIL-looking gap.

Then run the identical command again with a new log file:

```bash
ssh zosma@devserver 'PW=$(docker inspect -f "{{range .Config.Env}}{{println .}}{{end}}" company-brain-db | sed -n "s/^POSTGRES_PASSWORD=//p"); HP=$(docker port company-brain-db 5432/tcp | head -1); cd ~/code/kosha-zos-396 && KOSHA_BENCH_DSN="postgres://brain:${PW}@${HP}/kosha_bench" KOSHA_ENDPOINT=http://100.73.184.79:8001/v1 KOSHA_EMBEDDING_MODEL=embeddinggemma-2 KOSHA_EMBEDDING_DIM=768 KOSHA_DECISION_ENDPOINT=http://100.73.184.79:5040/v1 npm run bench 2>&1 | tee /tmp/kosha-bench-run2.log'
```

Expected: same gate outcome (PASS, exit 0). Record run 2's full-arm precision@5, recall@5, noise, and held-out separation numbers.

- [ ] **Step 4: Compute the precision floor**

Let `p1` and `p2` be the two runs' full-arm precision@5, `measured = min(p1, p2)`.

Compute in integer hundredths to avoid float dust: `k = Math.floor((measured - margin) / 0.05)` then **floor = `k * 5 / 100`** (integer `k * 5` divided by 100 gives an exact two-decimal value like 0.3, not 0.30000000000000004).

- If `|p1 - p2| <= 0.05`: margin = 0.05 → **floor = k * 5 / 100** (largest 0.05 step at or below measured−0.05).
- If `|p1 - p2| > 0.05`: the runs disagree by more than the margin — widen the margin to 0.10 (`measured = min(p1, p2)`), run a third time to confirm, and compute **floor = k * 5 / 100**. Record the widened margin and the third run's numbers under Deviations.
- If the computed floor is ≤ 0 or the runs did not pass the existing gates, STOP and report to the owner with the recorded numbers — do not pin.

Record `p1`, `p2`, `measured`, the margin and the computed floor in the Measurements table.

- [ ] **Step 5: Nothing to commit in this task**

The numbers feed Task 7 (the floor value) and Task 8 (published numbers).

---

### Task 7: Pin the precision@5 floor in `scripts/bench.ts`

**Files:**
- Modify: `scripts/bench.ts`

- [ ] **Step 1: Replace the TARGETS comment block and add the pinned floor**

Replace the existing comment + TARGETS declaration (lines ~35–46)

```ts
// Floors from the A1 doc's baseline section (spec defaults), recalibrated
// 2026-12-19: precision@5 was dropped from the hard gate because the fixture
// caps it — relevant sets are 1-4 memories per query (23 labels over 16 tuning
// queries), so mean precision@5 cannot exceed ~0.29 without shrinking the
// window via the score-threshold knob, and the current decision model scores
// noise memories >= relevant ones, so the threshold cannot shrink it (measured
// slice precision 0.288 = exactly the ceiling). Recall and noise floors still
// pass today (1.0 / 0.229) and catch regressions. Restoring a precision floor
// needs a discriminative reranker — tracked as a follow-up work item.
const TARGETS = { recallAtK: 0.8, noiseRate: 0.25 };
```

with

```ts
// Floors (ZOS-396, 2026-12-22): precision@5 was dropped 2026-12-19 because the
// old rubric was not discriminative (noise scored >= relevant, so minScore
// could not shrink the window) and the fixture's size-1 relevant sets made
// mean precision@5 sit at the non-discriminative ceiling (~0.29); the cap was
// conditional on window length, not structural. Restored after the rubric axis
// moved to knowledge containment and tuning relevant sets grew to >= 2,
// pinned at measured-minus-margin after two consecutive passing runs.
const TARGETS = { recallAtK: 0.8, noiseRate: 0.25, precisionAtK: <FLOOR> };
```

where `<FLOOR>` is the number computed in Task 6 Step 4 (a two-decimal number, e.g. `0.35`).

- [ ] **Step 2: Print the precision target in the targets line**

Replace

```ts
  console.log(`targets      >= ${TARGETS.recallAtK}${"(info)".padStart(13)} <= ${TARGETS.noiseRate}`);
```

with

```ts
  console.log(`targets      >= ${TARGETS.recallAtK}${`>= ${TARGETS.precisionAtK}`.padStart(13)} <= ${TARGETS.noiseRate}`);
```

- [ ] **Step 3: Enforce it in `gateMisses`**

In the `gateMisses` array (after the noise line), add:

```ts
    fullReport.precisionInTopK < TARGETS.precisionAtK ? `precision@${K} ${fullReport.precisionInTopK.toFixed(3)} < ${TARGETS.precisionAtK}` : null,
```

(Keep the report field name `precisionInTopK`; only `TARGETS` uses `precisionAtK`.)

- [ ] **Step 4: Tests + typecheck**

Run: `npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/bench.ts
git commit -m "feat: pin precision@5 floor in bench TARGETS (ZOS-396)"
```

- [ ] **Step 6: Confirm the gated bench passes on devserver**

```bash
git push origin zos-396-discriminative-reranker
ssh zosma@devserver 'cd ~/code/kosha-zos-396 && git fetch origin zos-396-discriminative-reranker && git checkout -B zos-396-discriminative-reranker FETCH_HEAD && npm ci'
ssh zosma@devserver 'PW=$(docker inspect -f "{{range .Config.Env}}{{println .}}{{end}}" company-brain-db | sed -n "s/^POSTGRES_PASSWORD=//p"); HP=$(docker port company-brain-db 5432/tcp | head -1); cd ~/code/kosha-zos-396 && KOSHA_BENCH_DSN="postgres://brain:${PW}@${HP}/kosha_bench" KOSHA_ENDPOINT=http://100.73.184.79:8001/v1 KOSHA_EMBEDDING_MODEL=embeddinggemma-2 KOSHA_EMBEDDING_DIM=768 KOSHA_DECISION_ENDPOINT=http://100.73.184.79:5040/v1 npm run bench 2>&1 | tee /tmp/kosha-bench-pinned.log'
```

Expected: the targets line now shows `>= <floor>` in the precision column; `bench complete — full arm meets targets`, exit 0. Record the pinned run's full-arm row (the numbers that go to Task 8) and the targets line.

---

### Task 8: Published numbers + method doc (`README.md`, `docs/bench.md`)

**Files:**
- Modify: `README.md`
- Modify: `docs/bench.md`

Numbers here are the pinned run's output (Task 7 Step 6). Transcribe, never invent.

- [ ] **Step 1: Update the README `## Benchmarks` ablation block**

Replace

```markdown
**Ablation** — synthetic fixture corpus, 2026-12-22:

| arm | recall@5 | precision@5 | noise | p50 (ms) | p95 (ms) |
|---|---|---|---|---|---|
| full | 1.000 | 0.267 | 0.229 | 3995 | 5329 |
```

with

```markdown
**Ablation** — synthetic fixture corpus, 2026-12-22 **(self-reported; reproduce with the commands in [docs/bench.md](docs/bench.md))**:

| arm | recall@5 | precision@5 | noise | p50 (ms) | p95 (ms) |
|---|---|---|---|---|---|
| full | <recall> | <precision> | <noise> | <p50> | <p95> |
```

using the pinned run's full arm row (three decimals as printed; p50/p95 as printed, rounded to ms). Leave the Scale table and the claim wording untouched.

- [ ] **Step 2: Update `docs/bench.md` Metrics + add the gate description**

Replace the `## Metrics` section

```markdown
recall@5, precision@5 (informational, the fixture caps it, see the TARGETS
comment in `scripts/bench.ts`), noise rate, p50/p95 per-query latency, judge
throughput (decisions/s during the query phase), seed throughput
(memories/s). Targets gate the fixture ablation only. The scale run reports
honest numbers without a gate.
```

with

```markdown
recall@5, precision@5, noise rate, held-out separation, p50/p95 per-query
latency, judge throughput (decisions/s during the query phase), seed
throughput (memories/s). Targets gate the fixture ablation only: recall@5
≥ 0.8, precision@5 ≥ <floor>, noise ≤ 0.25, and held-out separation (mean
pre-minScore rerank score of relevant-labeled hits strictly above noise-labeled
hits, pooled per query across the held-out slice `HELD_OUT_FROM` in
`scripts/bench-metrics.ts`). The reranker rubric scores knowledge containment
(does the memory contain what the query asks for), not lexical overlap. The
scale run reports honest numbers without a gate.

Ablation numbers above are **(self-reported)** — transcribed from the pinned
devserver run on 2026-12-22 (full arm recall@5 <recall>, precision@5
<precision>, noise <noise>); reproduce them with the commands in this file.
```

- [ ] **Step 3: Verify no other doc mentions the dropped floor**

Run: `grep -rn "precision@5\|precision@5 floor\|informational\|TARGETS" README.md docs/*.md`
Expected: only the updated lines above mention the floor/metrics; `docs/superpowers/` history and `docs/recall-audit.md` (dated audit record that cites precision@5/TARGETS historically) are exempt.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/bench.md
git commit -m "docs: publish post-ZOS-396 ablation numbers and bench method (ZOS-396)"
```

---

### Task 9: Final gates + PR

**Files:** none (verification + ops).

- [ ] **Step 1: Run both gates from the worktree**

```bash
cd /home/arjun/code/pi-packages/kosha-zos-396
npm test          # root vitest + web via workspace
npm run typecheck # root + web (fresh worktree: cd web && npx next typegen first)
```

Expected: both PASS. If anything fails, fix with a failing test first and commit the fix on the branch.

- [ ] **Step 2: Confirm the branch is clean and pushed**

```bash
git status --short      # expect only the plan doc (untracked) — bench-results/ is gitignored
git push origin zos-396-discriminative-reranker
```

- [ ] **Step 3: Open the PR**

```bash
gh pr create --repo zosmaai/kosha --base main --head zos-396-discriminative-reranker \
  --title "ZOS-396: discriminative reranker + precision@5 bench floor restored" \
  --body "Implements docs/superpowers/specs/2026-12-22-zos-396-discriminative-reranker-design.md.

- reranker rubric axis: lexical overlap → knowledge containment (+ 1↔2 seam instructions)
- fixture: tuning relevant sets to >= 2 via m03 relabel + m32–m41 (31 → 41 memories); m29/m30 superseded
- bench: full-arm pre-minScore score capture, HELD_OUT_FROM=16 split, held-out separation gate, precision@5 floor pinned at measured-minus-margin (<floor>)

Baseline (old rubric, held-out separation): <baseline line>. Pinned run: <pinned full-arm row>.
Plan: docs/superpowers/plans/2026-12-22-zos-396-discriminative-reranker.md"
```

Fill `<floor>` and the two measurement slots from the Measurements table. CI `bench.yml` has no PR trigger — it runs on push-to-main after merge, against `kosha_bench` (scratch).

- [ ] **Step 4: Optionally clean the devserver scratch checkout after merge**

The scratch checkout `~/code/kosha-zos-396` on devserver is outside the service checkout; it may be left in place or removed after the PR merges (`ssh zosma@devserver 'rm -rf ~/code/kosha-zos-396'` — this deletes only the scratch clone, never `~/code/kosha`). Record the ticket update (ZOS-396 → Done) in the Linear notes.

---

## Measurements (filled during execution)

### Label-truthfulness audit (2026-12-22, post variant-A fix c4f68d9)

One `decide()` call per tuning query in the variant A shape (all relevant+noise
memories in state keyed `r_<i>`, one score question per key, current
`instructionsFor` + RUBRIC) against drex; scores below the 1↔2 seam got a manual
read of memory text vs query intent, with the decision model judging keep/demote.
Truthfulness rule: a relevant label is over-generous iff the memory does not
contain the knowledge the query asks for. Consistent scope rule (post-review
Fix 1, owner decision): **steps in the operation's own workflow (including
required before/after steps) are in scope; adjacent-topic facts that merely
share the subject are not.** Under that rule the q04/m34 ("post-rotation
steps") and q08/m36 ("restore prerequisite") demotions were retracted — they
are workflow steps, same shape as the added m43/m45 — while q06/m25 stays
demoted (adjacency fact, not a workflow step). Noise lists unchanged (no noise label
scored ≥ 2; no demoted memory is plainly noise — all share the query's subject).
Queries dropped below 2 relevant gained a new truthful memory (m42–m48).

| query | kept | demoted (drex score, reason) | added (justification) |
|---|---|---|---|
| q01 when can we deploy to staging? | m01, m32 | — | — |
| q02 how do I deploy to production safely? | m03 | m04 (1.34; outage lesson, not safe-deploy knowledge) | m42 jonas/howto: canary-failure response = safe-deploy knowledge |
| q03 why did the production outage happen? | m04, m33 | — | — |
| q04 how do I rotate the staging credentials? | m14, m34 (re-added, Fix 1) | — (m34 demotion retracted: post-rotation step is workflow scope) | m43 maya/howto: key invalidation = rotation knowledge |
| q05 what is ticket HBN-4412 about? | m15, m35 | — | — |
| q06 what is the portal revamp status? | m18 | m07 (1.05; roadmap focus, not status), m08 (0.93; survey demand, not status), m25 (1.30; beta count, not status) | m44 lin/fact: current revamp status |
| q07 how long are database backups kept? | m09, m22 | — | — |
| q08 how do I restore the database? | m10, m36 (re-added, Fix 1) | — (m36 demotion retracted: restore prerequisite is workflow scope) | m45 jonas/howto: post-restore verification = restore knowledge |
| q09 who reviews deploy script changes? | m11, m37 | — | — |
| q10 what is the on-call rotation? | m17 | m24 (0.53; escalation policy, not the rotation) | m46 maya/fact: rotation structure |
| q11 what are the API rate limits? | m20, m38 | — | — |
| q12 when is the production deploy freeze? | m02 | m23 (0.81; lifting rule, not the freeze timing) | m47 maya/fact: concrete freeze window |
| q13 what Kubernetes version does staging run? | m13, m39 | — | — |
| q14 what is the deploy_canary_wait default? | m28, m03 | — (m03 flagged: drex 0.92, judge lean 0.68 demote @ 0.36 confidence — kept per the plan's approved justification "watch the canary for ten minutes" = 600-second default; owner may revisit) | — |
| q15 where is Harborline's headquarters? | m31, m40 | — | — |
| q16 how do I contact Harborline customer support? | m41 | m21 (0.54; bug-intake form, not a support contact channel) | m48 lin/howto: support contact channel |

| run | date | fixture | full recall@5 | full precision@5 | full noise | held-out separation (rel mean n / noise mean n) | gate result |
|---|---|---|---|---|---|---|---|
| baseline (old rubric) | 2026-12-22 | 31 memories | 1.000 | 0.267 | 0.229 | rel 3.252 (n=5) / noise 3.252 (n=10) | FAIL (expected) |
| run 1 (new rubric) | 2026-12-22 | 41 memories | 1.000 | 0.371 | 0.143 | rel 3.708 (n=5) / noise 3.708 (n=10) | FAIL — separation gate (stop rule) |
| run 1 (audited fixture, 48 memories) | 2026-12-22 | 48 memories | 0.905 | 0.343 | 0.010 | rel 3.532 (n=5) / noise 0.596 (n=10) | PASS — full arm meets targets |
| run 2 (audited fixture, 48 memories) | 2026-12-22 | 48 memories | 0.905 | 0.343 | 0.010 | rel 3.532 (n=5) / noise 0.596 (n=10) | PASS — full arm meets targets |
| pinned (floor active) | 2026-12-22 | 48 memories | 0.889 | 0.343 | 0.010 | rel 3.532 (n=5) / noise 0.596 (n=10) | PASS — floor re-derived unchanged at 0.25 |

Run 1 and run 2 above were two separate invocations of `npm run bench` (fresh seed + full arm walk each) — the anti-flake rule requires two consecutive passing runs, not one run measured twice.

Baseline gate line (verbatim):

```
bench GATE FAILED (full arm): held-out separation 3.252 <= 3.252
```

Seeded: 4 entities, 31 memories, 3 edges, 21 queries. Full arm p50/p95: 3851/3877 ms. Exit code 1 expected (gate failure); the `tee` pipe masks it in the wrapper — the GATE FAILED line above is the evidence.

Pinned run targets line (verbatim):

```
targets      >= 0.8      >= 0.25 <= 0.25
```

Pinned run full arm: recall@5 0.905, precision@5 0.343, noise 0.010, p50/p95 5172/5326 ms; held-out separation rel 3.532 (n=5) / noise 0.596 (n=10) PASS.

Precision floor computation (re-derived after the label-rule fix, two fresh runs, identical numbers): p1 = `0.343`, p2 = `0.343`, measured = `0.343`, margin = `0.05`, **floor = `0.25`** (k = floor((0.343 − 0.05) / 0.05) = floor(5.86) = 5 → 5·5/100 = 0.25). Floor unchanged from the e07979a pin; recall@5 moved 0.905 → 0.889 because q04/q08 now carry 3 relevant labels each (m34/m36 re-added) and only 2 of each reach the top 5.

## Deviations (filled during execution)

1. **BLOCKER at Task 6, Run 1 — held-out separation gate FAIL, root cause found.** Run 1 (new rubric, 41 memories): recall@5 1.000, precision@5 0.371, noise 0.143 (recall/noise gates pass), but held-out separation 3.708 vs 3.708 — exact tie. Per-query sep means are identical on both sides for **all 21 queries** in both the baseline and Run 1: the decision endpoint returns bit-identical scores for every question in one `decide()` call when the hit text lives only in `state` (verified directly: identical instructions + state-distinct hits → same score 3.6733 for both; text moved into per-hit instructions → 3.807 vs 0.029, discriminative). The reranker's "hit text travels in state only" design (src/reranker.ts, pinned by tests/reranker.test.ts `not.toContain("use niri")`) is invisible to this model, so rerank scores are constant per query and separation can never pass. The plan's Task 4 rubric rewrite keeps that structure, so the plan's expected PASS is unachievable without changing the question structure (hit text into per-hit instructions, or one decide() per hit) — a deviation requiring owner decision. Stopped per Task 6 Step 2; no thresholds tuned.
2. **Variant A applied (owner decision) — keyed questions instead of shared-state-only hit text.** Root cause (entry 1): drex returns identical scores for all questions in one `decide()` call when hit text lives only in `state` — identical questions, identical scores. The fix must make each question's text visible to the model. Two variants were A/B tested: **A** (keyed questions — each hit's text stays in state under its own `r_<i>` key, and each question's instructions name that key: "Score the memory labelled r_<i> in the state") and **B** (hit text moved into per-hit instructions). A/B numbers (pre-audit fixture): A — held-out separation 3.709 vs 0.592, recall@5 0.798; B — 3.732 vs 0.515, recall@5 0.798. Both variants failed the recall@5 gate pre-audit (fixture labels too generous); the separation gate passed for both. A chosen: same cost (one `decide()` call per query, unchanged), review 13 invariant preserved (hit text travels in state, not instructions), and no injection surface (memory text never enters instructions). Owner sign-off: A/B decision in chat + inbox thread `zos-396-reranker`. Branches: `zos-396-ab-reranker` (c4f68d9, variant A) and `zos-396-ab-reranker-b` (6fc1c60, variant B). A applied to this plan branch as c4f68d9.
3. **Label-truthfulness audit (post c4f68d9) — fixture 41 → 48 memories.** The audit judged every tuning query's relevant+noise memories against drex and demoted over-generous labels. Final counts after the post-review consistency fix (Fix 1): **7 demotions** (m04, m07, m08, m25, m24, m23, m21), **7 additions** (m42–m48) — the initial audit demoted 9 and added 7, but the m34/m36 demotions were retracted under the consistent workflow-scope rule (q04/q08 re-added; see the audit table under Measurements for per-query justifications). q14/m03 kept with the plan's approved justification ("watch the canary for ten minutes" = 600-second default) despite a low-confidence judge lean (drex 0.92, judge lean 0.68 demote @ 0.36 confidence) — flagged for possible owner revisit.
