# Link Recall + Wiki Dashboard (Phase 4 / B2 + B3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recall surfaces answers through wiki link chains (related-edge traversal with query-time supersession, results citing their memory), the bench re-runs green with those paths active, and the dashboard shows links plus curation state (superseded chains, orphan insights, per-source ingest counts).

**Architecture:** B2 adds a third candidate list to `recall()`: neighbours of the top fused hits via `memory_edges` (related), superseded neighbours resolved through `superseded_by` chains to the active truth, all best-effort (additive, never fails recall, never mutates rows). B3 extends the existing `/api/graph` + overview page: related edges become graph links, and a new curation panel reports superseded chains, orphans and per-source counts. No schema changes — Phase 3's edges table is the input.

**Tech Stack:** TypeScript (ESM, Node 20+), Postgres (pgvector), vitest (FakeDb / fakePool — no live DB in tests), Next.js web app.

**Roadmap:** [docs/superpowers/roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md](../roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md)
**Phase:** Phase 4: Link recall + wiki dashboard (B2 + B3)
**Spec:** [docs/superpowers/specs/2026-12-18-kosha-growth-roadmap-design.md](../specs/2026-12-18-kosha-growth-roadmap-design.md) (§B2, §B3)
**Worktree:** `~/code/pi-packages/kosha-phase-4-link-recall` (branch `phase-4-link-recall-dashboard`)

---

## Context for the implementer

**Current state (read these first):**

- `src/recall.ts` — hybrid recall: vector + FTS searches (both `m.status = 'active'`, filters inside), RRF fusion (`src/rrf.ts`), optional rerank of the top-20 pool, slice. `filterClause(startIndex, input)` hardcodes the active-status predicate; `$1` is the query/vector, filters start at `$2`.
- `src/edges.ts` — Phase 3 emitted `memory_edges`: `related` (memory↔memory, canonical uuid order, one row per unordered pair, cosine ≥ 0.8 same-source) and `derives-from` (memory→`backfilled_files` packet).
- `src/schema.sql` — `memory_edges` table exists; `memories.superseded_by` is the single source of truth for supersession (no `supersedes` edge).
- `src/db.ts` — `Db.query<T>(sql, params): Promise<T[]>` returns rows directly (not `{rows}`).
- `web/src/lib/mcp-format.ts` — `formatRecall` renders MCP recall text: `- [category] (entity, date) content` + optional `session:` line. It never shows the memory id.
- `web/src/app/api/graph/route.ts` — returns `{ entities, memories, generated_at }`; `web/src/components/graph-card.tsx` fetches it and calls `buildGraphData` (`web/src/lib/graph.ts`), which already emits `belongs` and `supersede` links; `graph-canvas.tsx` styles `supersede` specially, everything else gets default link styling.
- `web/src/app/graph/page.tsx` — server component, queries `getPool()` directly in a `Promise.all`, renders KPI card + GraphCard + Composition/Entity/Activity cards + Newest memories table.
- `scripts/bench.ts` — A3 bench: seeds `tests/fixtures/bench-corpus.json` into a bench-owned DB (TRUNCATE guard), runs 4 ablation arms, checks superseded leaks, writes gitignored `bench-results/latest.json`. Fixture has 31 memories (m06 is the one superseded row, → m01), 16 queries.
- Tests are fake-based: root `tests/fakes.ts` (`FakeDb` routes by SQL substring), web `*.test.ts` use a `fakePool()` literal (see `web/src/lib/directory.test.ts`). No live DB anywhere.

**Key invariants (do not break):**

- Recall never fails a task: link traversal is additive and wrapped — any failure keeps the fused results.
- Never mutate edges or memories: supersession resolution reads only (`superseded_by` chains are followed, never rewritten). Spec §B2: append-only.
- Superseded nodes are never results and never traversal hubs; chains resolve to the active successor at query time.
- No schema changes in this phase.

**Run tests:** `npm test` (root vitest, then web workspace). Single file: `npx vitest run tests/recall.test.ts`. Typecheck: `npm run typecheck`. All commands run in the worktree root.

**Baseline:** the bench has never run on this branch (Phase 3 skipped it — recall-only). Before Task 1, run `npm run bench` on devserver (env in Task 5) and keep the arm table: it is the no-new-regression reference for Task 5. If devserver is unreachable, compare against `docs/recall-audit.md` aggregates and note the caveat in the PR.

**Design deviations from the spec, deliberate:**

1. Spec §B3 says "admin sees curation state", but the codebase has **no role system** (checked: no `role`/`admin` in `web/src/lib/users.ts`, `session.ts`, `auth.ts`, `docs/users.md` — the People page is open to any signed-in user). The curation panel is shown to every signed-in user, consistent with the rest of the dashboard. If roles land later, gate the panel then.
2. The bench covers link paths by seeding fixture edges (traversal then runs on **every** recall call in every arm) + unit tests proving traversal semantics. A query whose relevant memory is reachable *only* via traversal is not constructible on the current dense fixture without inventing memories; the fixture edges are noise-safe against all 16 existing query labels (verified: no edge connects two memories where one is labeled `noise` and the other relevant in the same query). If pure link-only queries are ever wanted, that is a fixture-authoring follow-up.

**Risk:** branch `phase-2-recall-relevance-fix` (unmerged, separate worktree) also touches `src/recall.ts`. Expect a merge conflict there when both land; this phase's changes are additive around the fusion step.

---

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `src/recall.ts` | Modify | Link traversal (third fusion list), supersession chain resolution, `LINK_SEEDS` export |
| `tests/recall.test.ts` | Modify | Traversal + supersession + best-effort + append-only tests |
| `web/src/lib/mcp-format.ts` | Modify | `formatRecall` cites the memory id |
| `web/src/lib/mcp-format.test.ts` | Modify | Updated expected line format |
| `tests/fixtures/bench-corpus.json` | Modify | `edges` array (3 related pairs) |
| `tests/bench-corpus.test.ts` | Modify | Fixture validation for edges |
| `scripts/bench.ts` | Modify | Seed edges; TRUNCATE `memory_edges`; report edge count |
| `web/src/app/api/graph/route.ts` | Modify | Return `edges` (related) |
| `web/src/lib/graph.ts` | Modify | `buildGraphData` emits `related` links |
| `web/src/lib/graph.test.ts` | Modify | Related-link tests |
| `web/src/components/graph-card.tsx` | Modify | Pass fetched edges to `buildGraphData` |
| `web/src/lib/curation.ts` | Create | Curation stats queries (chains, orphans, per-source) |
| `web/src/lib/curation.test.ts` | Create | Query/shape tests |
| `web/src/app/graph/page.tsx` | Modify | Curation card |

No migration, no new page, no new route.

---

### Task 1: Link traversal in `recall()` (B2 core)

**Files:**
- Modify: `src/recall.ts`
- Test: `tests/recall.test.ts`

- [ ] **Step 1: Update the test helper and write failing tests**

In `tests/recall.test.ts`, the existing `dbWith` helper would feed hit-shaped rows into the new edge query. Route edges away explicitly, and add the traversal tests. Replace the helper:

```ts
function dbWith(vectorRows: unknown[], ftsRows: unknown[]) {
  return new FakeDb((sql) =>
    sql.includes("<=>") ? vectorRows : sql.includes("memory_edges") ? [] : ftsRows,
  );
}
```

Add a row helper next to `hit`:

```ts
function linkedRow(id: string, content: string, status: string, supersededBy: string | null) {
  return { ...hit(id, content), status, superseded_by: supersededBy };
}
```

Add these tests inside `describe("recall", ...)`:

```ts
it("folds related neighbors of top hits into the fusion", async () => {
  const db = new FakeDb((sql) => {
    if (sql.includes("<=>")) return [hit("a", "alpha")];
    if (sql.includes("memory_edges")) return [{ from_id: "a", to_memory_id: "c" }];
    if (sql.includes("m.id = ANY")) return [linkedRow("c", "gamma", "active", null)];
    return [];
  });
  const results = await recall({ db, embed }, { query: "alpha" });
  expect(results.map((r) => r.id).sort()).toEqual(["a", "c"]);
  const neighbor = db.calls.find((c) => c.sql.includes("m.id = ANY"));
  expect(neighbor?.sql).not.toMatch(/AND\s*$/); // unscoped: no trailing AND
});

it("passes seed ids to the edge query and applies scope filters to neighbors", async () => {
  const db = new FakeDb((sql) => {
    if (sql.includes("<=>")) return [hit("a", "alpha")];
    if (sql.includes("memory_edges")) return [{ from_id: "a", to_memory_id: "c" }];
    if (sql.includes("m.id = ANY")) return [linkedRow("c", "gamma", "active", null)];
    return [];
  });
  await recall({ db, embed }, { query: "alpha", entity: "arjun", category: "fact" });
  const edge = db.calls.find((c) => c.sql.includes("memory_edges"));
  expect(edge?.params?.[0]).toEqual(["a"]);
  const neighbor = db.calls.find((c) => c.sql.includes("m.id = ANY"));
  expect(neighbor?.sql).toContain("m.entity_id = (SELECT id FROM entities WHERE name = $2)");
  expect(neighbor?.sql).not.toContain("m.status = 'active'");
  expect(neighbor?.params?.slice(1)).toEqual(["arjun", "fact"]);
});

it("keeps fused results when link traversal fails", async () => {
  const db = new FakeDb((sql) => {
    if (sql.includes("<=>")) return [hit("a", "alpha")];
    if (sql.includes("memory_edges")) throw new Error("edges table missing");
    return [];
  });
  const results = await recall({ db, embed }, { query: "alpha" });
  expect(results.map((r) => r.id)).toEqual(["a"]);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/recall.test.ts`
Expected: the three new tests FAIL (no traversal — neighbor `c` never appears; the filter test throws on missing `db.calls` entries or mismatched SQL). Existing tests still pass.

- [ ] **Step 3: Implement traversal in `src/recall.ts`**

Add the constants and helpers after `RERANK_POOL`:

```ts
/** Link traversal (spec §B2): the top fused hits seed related-edge expansion;
 *  neighbors rejoin the fusion as a third list so they compete on rank. */
export const LINK_SEEDS = 5;

const LINK_COLUMNS = `${SELECT_COLUMNS}, m.status, m.superseded_by`;

type LinkedRow = MemoryHit & { status: string; superseded_by: string | null };

/** All-status fetch by id under the caller's filters: traversal must see
 *  superseded rows so chains can be resolved at query time. The filter clause is
 *  joined conditionally — an unscoped query leaves `filters.sql` empty. */
async function fetchLinked(db: Db, ids: string[], filters: { sql: string; params: unknown[] }): Promise<LinkedRow[]> {
  return db.query<LinkedRow>(
    `SELECT ${LINK_COLUMNS}
     FROM memories m JOIN entities e ON e.id = m.entity_id
     WHERE m.id = ANY($1::uuid[])${filters.sql ? ` AND ${filters.sql}` : ""}`,
    [ids, ...filters.params],
  );
}

/** related edges are undirected, stored in canonical order: the neighbor is the
 *  endpoint that is not a seed. An edge between two seeds yields no neighbor. */
async function neighborIds(db: Db, seeds: string[]): Promise<string[]> {
  const rows = await db.query<{ from_id: string; to_memory_id: string }>(
    `SELECT from_id, to_memory_id FROM memory_edges
     WHERE kind = 'related' AND (from_id = ANY($1::uuid[]) OR to_memory_id = ANY($1::uuid[]))`,
    [seeds],
  );
  const seedSet = new Set(seeds);
  const out: string[] = [];
  for (const row of rows) {
    const other = seedSet.has(row.from_id) ? row.to_memory_id : row.from_id;
    if (!seedSet.has(other) && !out.includes(other)) out.push(other);
  }
  return out;
}
```

Give `filterClause` an `activeOnly` parameter (default keeps both searches unchanged):

```ts
function filterClause(
  startIndex: number,
  input: Pick<RecallInput, "entity" | "category" | "kind" | "since">,
  activeOnly = true,
) {
  const parts = activeOnly ? ["m.status = 'active'"] : [];
  // ...rest of the function body unchanged...
```

In `recall()`, replace the block from `const byId = new Map...` through the `const hits = reciprocalRankFusion(lists)...` lines with:

```ts
  const byId = new Map<string, MemoryHit>();
  for (const list of lists) for (const row of list) byId.set(row.id, row);

  // Link traversal (spec §B2): neighbors of the top fused hits rejoin the fusion
  // as a third list. Additive and best-effort — a failure keeps the fused results.
  const seeds = reciprocalRankFusion(lists).slice(0, LINK_SEEDS).map((ranked) => ranked.id);
  if (seeds.length > 0) {
    try {
      const linkFilters = filterClause(2, input, false);
      const ids = await neighborIds(deps.db, seeds);
      const rows = ids.length > 0 ? await resolveChains(deps.db, await fetchLinked(deps.db, ids, linkFilters), linkFilters) : [];
      const fresh: MemoryHit[] = [];
      for (const row of rows) {
        if (byId.has(row.id)) continue;
        byId.set(row.id, row);
        fresh.push(row);
      }
      if (fresh.length > 0) lists.push(fresh);
    } catch {
      // additive path: missing links must not drop fused results
    }
  }

  const hits = reciprocalRankFusion(lists)
    .map((ranked) => byId.get(ranked.id))
    .filter((row): row is MemoryHit => row !== undefined);
```

(Task 2 adds `resolveChains`; for Task 1, add a temporary stub so the file compiles — replace it in Task 2:)

```ts
async function resolveChains(_db: Db, rows: LinkedRow[], _filters: { sql: string; params: unknown[] }): Promise<MemoryHit[]> {
  return rows
    .filter((row) => row.status === "active")
    .map((row) => ({ id: row.id, category: row.category, content: row.content, entity: row.entity, created_at: row.created_at, provenance: row.provenance }));
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/recall.test.ts`
Expected: all pass, including the six pre-existing tests (the `dbWith` edge routing keeps them unchanged).

- [ ] **Step 5: Commit**

```bash
git add src/recall.ts tests/recall.test.ts
git commit -m "feat(recall): fold related-edge neighbors of top hits into fusion (B2)"
```

---

### Task 2: Query-time supersession in traversal (B2)

**Files:**
- Modify: `src/recall.ts` (replace the Task 1 stub)
- Test: `tests/recall.test.ts`

- [ ] **Step 1: Write failing tests**

Add to `describe("recall", ...)`:

```ts
it("follows superseded_by chains to the active truth", async () => {
  const asked: string[][] = [];
  const db = new FakeDb((sql, params) => {
    if (sql.includes("<=>")) return [hit("a", "alpha")];
    if (sql.includes("memory_edges")) return [{ from_id: "a", to_memory_id: "d" }];
    if (sql.includes("m.id = ANY")) {
      const ids = params?.[0] as string[];
      asked.push(ids);
      if (ids.includes("d")) return [linkedRow("d", "old truth", "superseded", "e")];
      if (ids.includes("e")) return [linkedRow("e", "current truth", "superseded", "f")];
      if (ids.includes("f")) return [linkedRow("f", "newest truth", "active", null)];
    }
    return [];
  });
  const results = await recall({ db, embed }, { query: "alpha" });
  expect(results.map((r) => r.id)).toEqual(["a", "f"]);
  expect(asked).toEqual([["d"], ["e"], ["f"]]);
});

it("drops cyclic and dangling supersession chains", async () => {
  const db = new FakeDb((sql, params) => {
    if (sql.includes("<=>")) return [hit("a", "alpha")];
    if (sql.includes("memory_edges")) return [
      { from_id: "a", to_memory_id: "d" }, // dangling: superseded, no successor
      { from_id: "a", to_memory_id: "g" }, // cycle: g→h→g
    ];
    if (sql.includes("m.id = ANY")) {
      const ids = params?.[0] as string[];
      const rows = [];
      if (ids.includes("d")) rows.push(linkedRow("d", "dangling", "superseded", null));
      if (ids.includes("g")) rows.push(linkedRow("g", "g", "superseded", "h"));
      if (ids.includes("h")) rows.push(linkedRow("h", "h", "superseded", "g"));
      return rows;
    }
    return [];
  });
  const results = await recall({ db, embed }, { query: "alpha" });
  expect(results.map((r) => r.id)).toEqual(["a"]);
});

it("never mutates edges or memories during traversal", async () => {
  const db = new FakeDb((sql) => {
    if (sql.includes("<=>")) return [hit("a", "alpha")];
    if (sql.includes("memory_edges")) return [{ from_id: "a", to_memory_id: "d" }];
    if (sql.includes("m.id = ANY")) return [linkedRow("d", "old", "superseded", "e"), linkedRow("e", "new", "active", null)];
    return [];
  });
  await recall({ db, embed }, { query: "alpha" });
  for (const call of db.calls) {
    expect(call.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  }
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/recall.test.ts`
Expected: the three new tests FAIL (the Task 1 stub drops superseded rows instead of resolving chains; the cycle test fails because the stub has no cycle guard).

- [ ] **Step 3: Replace the stub with real chain resolution**

In `src/recall.ts`, add near the top (after `LINK_SEEDS`):

```ts
/** Supersession chains resolve within this many hops (cycle + runaway guard). */
const CHAIN_MAX_HOPS = 10;
```

Replace the stub with:

```ts
/**
 * Supersession at query time (spec §B2): follow `superseded_by` chains to the
 * active truth. Superseded rows are never results and never traversal hubs;
 * chains are bounded and cycle-safe via `seen`. Reads only — edges and rows are
 * never mutated (append-only invariant).
 */
async function resolveChains(
  db: Db,
  rows: LinkedRow[],
  filters: { sql: string; params: unknown[] },
): Promise<MemoryHit[]> {
  const out: MemoryHit[] = [];
  const seen = new Set<string>();
  let current = rows;
  for (let hop = 0; hop < CHAIN_MAX_HOPS; hop += 1) {
    const pending: string[] = [];
    for (const row of current) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      if (row.status === "active") {
        out.push({
          id: row.id,
          category: row.category,
          content: row.content,
          entity: row.entity,
          created_at: row.created_at,
          provenance: row.provenance,
        });
      } else if (row.superseded_by !== null) {
        pending.push(row.superseded_by);
      }
    }
    if (pending.length === 0) break;
    current = await fetchLinked(db, pending, filters);
  }
  // Rows still unresolved at the hop cap (or dangling) are dropped: recall stays bounded.
  return out;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/recall.test.ts`
Expected: all pass. Then run the full root suite: `npx vitest run` — all green.

- [ ] **Step 5: Commit**

```bash
git add src/recall.ts tests/recall.test.ts
git commit -m "feat(recall): resolve supersession chains at query time in traversal (B2)"
```

---

### Task 3: Recall results cite their memory (B2)

**Files:**
- Modify: `web/src/lib/mcp-format.ts`
- Test: `web/src/lib/mcp-format.test.ts`

- [ ] **Step 1: Update the failing test**

In `web/src/lib/mcp-format.test.ts`, the `formatRecall` expectation becomes (id inline in the tuple):

```ts
  it("renders one line per hit with the session when present", () => {
    const text = formatRecall([
      hit({ provenance: { session_id: "s-1" } }),
      hit({ id: "m2", category: "lesson", entity: "pm-agent", content: "Do not rebase shared branches." }),
    ]);
    expect(text).toBe(
      "2 memories:\n" +
        "- [fact] (arjun, 2026-12-01, m1) Books close on the 5th.\n  session: s-1\n" +
        "- [lesson] (pm-agent, 2026-12-01, m2) Do not rebase shared branches.",
    );
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -w web -- mcp-format`
Expected: FAIL — expected string contains `, m1)` which the current format lacks.

- [ ] **Step 3: Implement**

In `web/src/lib/mcp-format.ts`, `formatRecall`, change the line template:

```ts
    const line = `- [${hit.category}] (${hit.entity}, ${hit.created_at.slice(0, 10)}, ${hit.id}) ${hit.content}`;
```

(The REST `/api/recall` route already returns ids in JSON; this closes the MCP-text gap so agents can cite the memory a hit — including link-chain hits — came from.)

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -w web -- mcp-format`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/mcp-format.ts web/src/lib/mcp-format.test.ts
git commit -m "feat(recall): cite the memory id in formatted recall results (B2)"
```

---

### Task 4: Bench fixture edges + seeding (A3 link coverage)

**Files:**
- Modify: `tests/fixtures/bench-corpus.json`
- Modify: `tests/bench-corpus.test.ts`
- Modify: `scripts/bench.ts`

- [ ] **Step 1: Add edges to the fixture and a failing validation test**

In `tests/fixtures/bench-corpus.json`, add an `"edges"` key after `"memories"` (before `"queries"`):

```json
  "edges": [
    { "from": "m03", "to": "m28" },
    { "from": "m07", "to": "m08" },
    { "from": "m17", "to": "m24" }
  ],
```

Rationale (keep as a comment in the PR description, not the JSON): these are same-cluster insight pairs the real edge rule (same-source, cosine ≥ 0.8) would link — deploy-canary procedure ↔ canary-wait flag, portal roadmap ↔ survey evidence, on-call rotation ↔ oncall-bot escalation. Noise-safety checked against all 16 query labels: no edge pairs a `relevant` memory with a `noise` memory of the same query.

In `tests/bench-corpus.test.ts`, extend the `Fixture` interface:

```ts
  edges: { from: string; to: string }[];
```

Add the test:

```ts
  it("links only known, distinct memories without duplicate pairs", () => {
    const ids = new Set(corpus.memories.map((m) => m.id));
    const seen = new Set<string>();
    for (const e of corpus.edges) {
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
      expect(e.from).not.toBe(e.to);
      const pair = [e.from, e.to].sort().join("|");
      expect(seen.has(pair)).toBe(false);
      seen.add(pair);
    }
  });
```

- [ ] **Step 2: Run the fixture test**

Run: `npx vitest run tests/bench-corpus.test.ts`
Expected: PASS — this test validates the fixture data added in Step 1 (data tasks have no failing-first surface). The implementation gap it exposes is the missing seeding, confirmed next:

Run: `grep -n "memory_edges" scripts/bench.ts`
Expected: no output — the bench never seeds edges. Step 3 closes that gap; Task 5's bench run is the end-to-end check.

- [ ] **Step 3: Seed edges in `scripts/bench.ts`**

Extend the `Corpus` interface:

```ts
  edges: { from: string; to: string }[];
```

In `seed()`, change the TRUNCATE line and append edge insertion after the superseded-memories loop (before `return uuidToFixture`):

```ts
  await db.query("TRUNCATE memory_edges, memories, backfilled_files, entities");
```

```ts
  for (const e of corpus.edges) {
    await db.query(
      "INSERT INTO memory_edges (from_id, to_memory_id, kind) VALUES ($1, $2, 'related')",
      [uuidToFixture.get(e.from), uuidToFixture.get(e.to)],
    );
  }
```

Update the seeded log line in `main()`:

```ts
  console.log(`seeded ${corpus.entities.length} entities, ${corpus.memories.length} memories, ${corpus.edges.length} edges, ${corpus.queries.length} queries`);
```

And record coverage in `bench-results/latest.json` — add `edges: corpus.edges.length,` next to `k: K,` in the `writeFileSync` object.

- [ ] **Step 4: Run unit tests**

Run: `npx vitest run tests/bench-corpus.test.ts tests/bench-metrics.test.ts`
Expected: PASS (fixture validates; metrics untouched).

- [ ] **Step 5: Commit**

```bash
git add tests/fixtures/bench-corpus.json tests/bench-corpus.test.ts scripts/bench.ts
git commit -m "feat(bench): seed related edges into the A3 corpus (link-path coverage)"
```

---

### Task 5: A3 re-run with link paths (phase gate)

**Files:** none (verification only; `bench-results/` is gitignored).

- [ ] **Step 1: Run the bench**

Per spec §A3, the bench runs on devserver (tailnet endpoints; GitHub-hosted runners cannot reach them). Required env: `KOSHA_BENCH_DSN` (name must contain "bench"), `KOSHA_ENDPOINT`, `KOSHA_EMBEDDING_MODEL=embeddinggemma-2`, `KOSHA_EMBEDDING_DIM=768`, `KOSHA_DECISION_ENDPOINT` (base includes `/v1`), optionally `KOSHA_JUDGE_MODEL` / `KOSHA_LLM_MODEL` (recorded).

Run (from the worktree, on devserver):

```bash
npm run bench
```

Expected: report table with all four arms; **no `LEAK:` markers**; the seeded line shows `3 edges`; recall@5 / noise / precision show **no new regression vs the pre-change baseline** (Context section — capture it before Task 1). Traversal now runs inside every arm's recall calls (seeds > 0 → edge query; the unscoped filter join is conditional, so it cannot silently disable itself).

- [ ] **Step 2: Record actuals**

Paste the arm table and the baseline table into the PR description (bench-results/latest.json is gitignored). The precision@5 column is expected to miss the 0.90 floor on non-threshold arms — that is the documented fixture cap (`docs/recall-audit.md`: "the precision column is expected to miss 0.90 on non-threshold arms"), not a link-path failure; Phase 2 owns the floor and the gate. If recall/noise regress vs baseline: lower `LINK_SEEDS` — the only in-scope knob; the Phase-2 threshold config does not exist on this branch, so do not invent it. If the precision gate itself is required for the phase claim, this worktree must first be rebased onto `phase-2-recall-relevance-fix` (its existing precision failure is the query-understanding gap, not a link-traversal tuning target).

- [ ] **Step 3: Commit (if any fixture/knob adjustment was needed)**

```bash
git add -A && git commit -m "fix(bench): <adjustment> after A3 re-run"
```

(No commit if the run was green as-is.)

---

### Task 6: Related edges in the dashboard graph (B3)

**Files:**
- Modify: `web/src/app/api/graph/route.ts`
- Modify: `web/src/lib/graph.ts`
- Modify: `web/src/lib/graph.test.ts`
- Modify: `web/src/components/graph-card.tsx`

- [ ] **Step 1: Write failing tests**

In `web/src/lib/graph.test.ts`, add to the existing `describe("buildGraphData", ...)` (the file's fixtures: `entities` e1/e2, `memories` m1/m2/m3 where m2 is superseded→m3, and `all = { entity: "", categories: ["fact","lesson","howto"], activeOnly: false }`):

```ts
  it("adds related links when both endpoints are included", () => {
    const { links } = buildGraphData(
      { entities, memories, edges: [{ from_id: "m1", to_memory_id: "m3" }] },
      all,
    );
    expect(links).toContainEqual({ source: "mem:m1", target: "mem:m3", kind: "related" });
  });

  it("hides related links when an endpoint is filtered out", () => {
    const { links } = buildGraphData(
      { entities, memories, edges: [{ from_id: "m2", to_memory_id: "m3" }] },
      { ...all, activeOnly: true },
    );
    expect(links.some((l) => l.kind === "related")).toBe(false);
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -w web -- graph.test`
Expected: FAIL — `edges` is not a known property / links never contain `related`.

- [ ] **Step 3: Implement**

`web/src/lib/graph.ts` — add the type and the loop (after the supersede-edge loop, before `return`):

```ts
export interface GraphEdge { from_id: string; to_memory_id: string }
```

```ts
  // related edges only when both endpoints survive the filters
  for (const edge of data.edges ?? []) {
    if (!included.has(edge.from_id) || !included.has(edge.to_memory_id)) continue;
    links.push({ source: `mem:${edge.from_id}`, target: `mem:${edge.to_memory_id}`, kind: "related" });
  }
```

Widen the `data` parameter type of `buildGraphData`:

```ts
  data: { entities?: GraphEntity[]; memories?: GraphMemory[]; edges?: GraphEdge[]; entityColors?: Record<string, string> },
```

`web/src/app/api/graph/route.ts` — fetch and return edges (derives-from edges target packets, not memory nodes; the canvas shows related only):

```ts
    const edges = await db.query<{ from_id: string; to_memory_id: string }>(
      "SELECT from_id, to_memory_id FROM memory_edges WHERE kind = 'related'",
    );
    return json({ entities, memories, edges, generated_at: new Date().toISOString() });
```

`web/src/components/graph-card.tsx` — carry edges through the fetch and pass them to the builder. Change the `loaded` state type:

```ts
  const [loaded, setLoaded] = useState<{ key: string; memories: GraphMemory[]; edges: GraphEdge[]; failed: boolean } | null>(null);
```

Import `type GraphEdge` from `@/lib/graph` (add to the existing import). In the fetch `.then` and its `.catch` (the error branch must carry the new field too):

```ts
        .then((body) => setLoaded({ key, memories: body.memories ?? [], edges: body.edges ?? [], failed: false }))
```

```ts
          setLoaded({ key, memories: [], edges: [], failed: true });
```

In the `graph` useMemo, pass edges (buildGraphData filters by included endpoints, so no pre-filtering here):

```ts
  const graph = useMemo(
    () => buildGraphData({ entities: shownEntities, memories: shown, edges: loaded?.edges ?? [], entityColors: colors }, { entity: "", categories, activeOnly }),
    [shownEntities, shown, loaded, colors, categories, activeOnly],
  );
```

(`graph-canvas.tsx` needs no change: non-supersede links already get default styling.)

- [ ] **Step 4: Run tests + typecheck**

Run: `npm test -w web -- graph.test && npm run typecheck`
Expected: PASS; typecheck clean (route + card compile).

- [ ] **Step 5: Commit**

```bash
git add web/src/app/api/graph/route.ts web/src/lib/graph.ts web/src/lib/graph.test.ts web/src/components/graph-card.tsx
git commit -m "feat(web): show related memory edges in the graph (B3)"
```

---

### Task 7: Curation panel (B3)

**Files:**
- Create: `web/src/lib/curation.ts`
- Create: `web/src/lib/curation.test.ts`
- Modify: `web/src/app/graph/page.tsx`

- [ ] **Step 1: Write failing tests**

Create `web/src/lib/curation.test.ts` (fakePool pattern from `directory.test.ts`):

```ts
import { describe, expect, it } from "vitest";
import { curationStats } from "./curation";

function fakePool(rowsFor: (sql: string) => unknown[]) {
  const calls: string[] = [];
  const pool = {
    query: async (sql: string) => {
      calls.push(sql);
      return { rows: rowsFor(sql) };
    },
  };
  return { pool: pool as never, calls };
}

describe("curationStats", () => {
  it("reads superseded chains, orphans and per-source counts", async () => {
    const { pool, calls } = fakePool((sql) => {
      if (sql.includes("superseded_by")) return [{ id: "m2", content: "old", superseded_by: "m3", successor_status: "active" }];
      if (sql.includes("NOT EXISTS")) return [{ n: 4 }];
      return [{ entity: "arjun", files: 2, inserted: 5, failed: 0 }];
    });
    const stats = await curationStats(pool);
    expect(stats.superseded).toHaveLength(1);
    expect(stats.orphans).toBe(4);
    expect(stats.sources[0]).toEqual({ entity: "arjun", files: 2, inserted: 5, failed: 0 });
    expect(calls).toHaveLength(3);
  });

  it("reports zero orphans when the count row is empty", async () => {
    const { pool } = fakePool(() => []);
    const stats = await curationStats(pool);
    expect(stats.orphans).toBe(0);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -w web -- curation`
Expected: FAIL — module `./curation` does not exist.

- [ ] **Step 3: Implement `web/src/lib/curation.ts`**

```ts
import type pg from "pg";

export interface SupersededRow {
  id: string;
  content: string;
  superseded_by: string | null;
  /** Status of the successor: active / superseded (chain continues) / null (dangling). */
  successor_status: string | null;
}

export interface SourceRow { entity: string; files: number; inserted: number; failed: number }

/**
 * Curation state for the dashboard (spec §B3): superseded chains, orphan
 * insights (active memories with no links of either kind), per-source ingest
 * counts. captureTurns is synchronous, so there is no "pending" state to show.
 */
export async function curationStats(pool: Pick<pg.Pool, "query">) {
  const [chains, orphans, sources] = await Promise.all([
    pool.query<SupersededRow>(
      `SELECT m.id, m.content, m.superseded_by, s.status AS successor_status
         FROM memories m LEFT JOIN memories s ON s.id = m.superseded_by
        WHERE m.status = 'superseded'
        ORDER BY m.created_at DESC`,
    ),
    pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM memories m
        WHERE m.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM memory_edges e WHERE e.from_id = m.id OR e.to_memory_id = m.id)`,
    ),
    pool.query<SourceRow>(
      `SELECT e.name AS entity, count(f.id)::int AS files,
              coalesce(sum(f.inserted), 0)::int AS inserted,
              coalesce(sum(f.failed::int), 0)::int AS failed
         FROM backfilled_files f JOIN entities e ON e.id = f.entity_id
        GROUP BY e.name ORDER BY e.name`,
    ),
  ]);
  return { superseded: chains.rows, orphans: orphans.rows[0]?.n ?? 0, sources: sources.rows };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -w web -- curation`
Expected: PASS.

- [ ] **Step 5: Add the panel to `web/src/app/graph/page.tsx`**

Import and fetch — add to the imports:

```tsx
import { curationStats } from "@/lib/curation";
```

Add a fifth entry to the existing `Promise.all` (after `activity`):

```tsx
    curationStats(getPool()),
```

Update the destructure:

```tsx
  const [{ rows: totals }, { rows: recent }, { rows: entities }, { rows: activity }, curation] = await Promise.all([
```

Insert this card between the `mt-4 grid gap-4 lg:grid-cols-3` div (Composition/Entity/Activity) and the "Newest memories" card:

```tsx
      <Card className="mt-4 gap-0 py-0">
        <CardHeader className="flex items-center justify-between border-b border-border px-4 py-2.5">
          <CardTitle className="text-[9px] font-medium tracking-[0.2em] text-muted-foreground/80 uppercase">
            Curation
          </CardTitle>
          <span className="text-[10px] text-muted-foreground/60">
            {curation.orphans.toLocaleString("en")} unlinked · {curation.superseded.length.toLocaleString("en")} superseded
          </span>
        </CardHeader>
        <CardContent className="grid gap-6 px-4 py-5 lg:grid-cols-3">
          <div>
            <p className="mb-2 text-[12px] text-muted-foreground">Superseded chains</p>
            {curation.superseded.length === 0 ? (
              <p className="text-[12px] text-muted-foreground/70">Nothing superseded yet.</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {curation.superseded.map((row) => (
                  <li key={row.id} className="text-[12px] leading-relaxed">
                    {row.content.slice(0, 80)}
                    <span className="ml-1.5 text-muted-foreground/70">
                      → {row.successor_status ?? "dangling"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <p className="mb-2 text-[12px] text-muted-foreground">Orphan insights</p>
            <p className="font-display text-[24px] leading-none">{curation.orphans.toLocaleString("en")}</p>
            <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted-foreground/70">
              Active memories with no related or derives-from links yet.
            </p>
          </div>
          <div>
            <p className="mb-2 text-[12px] text-muted-foreground">Per-source ingest</p>
            {curation.sources.length === 0 ? (
              <p className="text-[12px] text-muted-foreground/70">No backfilled sources yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-0 text-[9px] tracking-[0.16em] uppercase">Entity</TableHead>
                    <TableHead className="text-right text-[9px] tracking-[0.16em] uppercase">Files</TableHead>
                    <TableHead className="text-right text-[9px] tracking-[0.16em] uppercase">Stored</TableHead>
                    <TableHead className="pr-0 text-right text-[9px] tracking-[0.16em] uppercase">Failed</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {curation.sources.map((row) => (
                    <TableRow key={row.entity}>
                      <TableCell className="pl-0 text-[12px]">{row.entity}</TableCell>
                      <TableCell className="text-right font-mono text-[11px] tabular-nums">{row.files}</TableCell>
                      <TableCell className="text-right font-mono text-[11px] tabular-nums">{row.inserted}</TableCell>
                      <TableCell className="pr-0 text-right font-mono text-[11px] tabular-nums">{row.failed}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </CardContent>
      </Card>
```

(`Table`, `TableHeader`, `TableBody`, `TableRow`, `TableHead`, `TableCell`, `Card`, `CardHeader`, `CardContent`, `CardTitle` are already imported in the page.)

- [ ] **Step 6: Run tests + typecheck**

Run: `npm test -w web && npm run typecheck`
Expected: PASS; typecheck clean.

- [ ] **Step 7: Commit**

```bash
git add web/src/lib/curation.ts web/src/lib/curation.test.ts web/src/app/graph/page.tsx
git commit -m "feat(web): curation panel — superseded chains, orphans, per-source counts (B3)"
```

---

### Task 8: Phase verification

**Files:**
- Modify: this plan file (checkboxes)

- [ ] **Step 1: Full test suite + typecheck**

Run: `npm test && npm run typecheck`
Expected: all green (root vitest + web vitest + both typechecks).

- [ ] **Step 2: Confirm phase-boundary health**

- No schema/migration changes (`git diff main -- src/schema.sql scripts/migrate.ts` is empty).
- Recall degrades safely: traversal is wrapped in try/catch; `npx vitest run tests/recall.test.ts` covers the failure path.
- Dashboard additive: `/api/graph` gained a key; overview page gained a card; no route removed.
- Bench: `npm run bench` record from Task 5 in the PR description.

- [ ] **Step 3: Mark this plan's steps complete and commit**

Flip every `- [ ]` to `- [x]` in this file, then:

```bash
git add docs/superpowers/plans/2026-12-19-kosha-growth-roadmap-phase-4-link-recall-wiki-dashboard.md
git commit -m "docs: mark phase-4 plan steps complete"
```

---

## Self-review notes

- **Spec coverage (§B2):** link traversal as a recall path (Task 1); query-time supersession — follow chains, never traverse/return superseded nodes, never mutate (Task 2); results cite the memory (Task 3); A3 re-run with link paths (Tasks 4–5). (§B3): browse memories/links/graph — related links in the existing graph (Task 6); curation state — superseded chains, orphan insights, per-source counts (Task 7). Topic map and connectors (Phase 6) explicitly out of scope; no Phase 5+ work appears here.
- **Placeholder scan:** every code step carries complete code; Task 5 is env-bound (documented: devserver, pinned models) with a record-actuals step instead of invented output.
- **Type consistency:** `LinkedRow`/`resolveChains`/`fetchLinked`/`neighborIds` used identically across Tasks 1–2; `GraphEdge` identical in graph.ts, graph-card.tsx, graph.test.ts; `curationStats` return shape `{ superseded, orphans, sources }` identical in curation.ts, curation.test.ts, page.tsx; `Corpus.edges` identical in bench.ts and bench-corpus.test.ts.
- **Phase boundary health:** additive recall path + additive dashboard; no migration; tests/CI green after every task; recall's never-fail invariant preserved by the traversal try/catch and the formatRecall change being display-only.
- **Review fixes (fresh-context plan review):** Task 1 — `fetchLinked` joins the optional filter clause conditionally (an unscoped query would otherwise emit a trailing `AND` that the best-effort try/catch silently swallowed, disabling traversal on 15 of 16 bench queries); the unscoped traversal test now asserts no trailing `AND`. Task 5 — acceptance restated to no-new-regression vs the pre-change baseline; sub-0.90 precision is the documented fixture cap (Phase 2 owns the floor/gate); the threshold-config fallback is removed because that config does not exist on this branch.