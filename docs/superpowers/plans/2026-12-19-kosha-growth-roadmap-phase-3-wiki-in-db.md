# Wiki-in-DB Schema + Ingest (Phase 3 / B1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans (recommended) or /skill:subagent-driven-development (if using separate subagents per task) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The wiki's storage model lands in Postgres (link edges, content hashes), and every ingest path — backfill, live capture API, connectors — writes exclusively through one gated path (`captureTurns`) that accepts transcript turns *or* plain text, chunks internally, and reports a three-way outcome (`stored` / `rejected` / `unvalidated`) so an LLM outage can never become a firehose or lose a file.

**Architecture:** `captureTurns` stays the single write path (curation invariant); it gains text input, internal chunking (callers never chunk), and the `unvalidated` outcome. A chat-LLM fallback validator makes the decision layer validate out of the box when the decision endpoint is unset (owner decision, 2026-12-18). `linkStored` emits `derives-from` (memory → source packet) and `related` (memory ↔ memory, cosine ≥ 0.8) edges after a successful capture. Backfill migrates onto `captureTurns`; unvalidated files are recorded `failed` and kept for retry.

**Tech Stack:** TypeScript (ESM, Node 20+), Postgres (pgvector), vitest (FakeDb — no live DB in tests), Next.js web app (typecheck only for this phase's web touch).

**Roadmap:** [docs/superpowers/roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md](../roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md)
**Phase:** Phase 3: Wiki-in-DB schema + ingest (B1)
**Spec:** [docs/superpowers/specs/2026-12-18-kosha-growth-roadmap-design.md](../specs/2026-12-18-kosha-growth-roadmap-design.md) (§B1)
**Worktree:** `~/code/pi-packages/kosha-phase-3-wiki-in-db` (branch `phase-3-wiki-in-db`)

---

## Context for the implementer

**Current state (read these first):**

- `src/capture.ts` — `captureTurns(deps, turns)` takes a turns array only, chunks inside distill, stores nothing when no validator, and throws on short validator results. Return: `{ stored, rejected }`.
- `src/session.ts` — `chunkText(text, maxChars = 60_000)` already exists; backfill calls it locally (`VALIDATE_BATCH = 10` is a deliberate local copy in `scripts/backfill.ts`).
- `scripts/backfill.ts` — its own per-file loop: chunk → distill → validate → remember → record → cleanup. Not yet on `captureTurns`.
- `src/decision-deps.ts` — `createDecisionDeps(cfg)` returns `{}` when `decisionEndpoint` is unset (validate/judge/rerank all absent).
- `src/validator.ts` — `createValidator` (System One judge) + shared `DURABILITY_MIN = 0.5`, `DURABILITY_CRITERIA`, `CATEGORY_DESCRIPTION` are exported for reuse.
- `web/src/app/api/capture/route.ts` — the only live-capture caller; returns `{ stored, rejected }`.
- Tests are FakeDb-based (`tests/fakes.ts`): handlers route by SQL substring. No live DB anywhere.

**Key invariants (do not break):**

- One write path: only `remember()` INSERTs into `memories`. Backfill and capture go through `captureTurns`.
- Never store unvalidated candidates: validator absent or outage → store nothing, keep the source for retry.
- Recall never fails a task; edge emission is best-effort and must never fail an ingest.
- Supersession stays the `memories.superseded_by` column — no `supersedes` edge (single source of truth).

**Run tests:** `npm test` (root vitest, then web workspace). Single file: `npx vitest run tests/capture.test.ts`. Typecheck: `npm run typecheck`.

**Behavior changes that are intentional (spec §B1 + owner decision):**

1. `createDecisionDeps` with no endpoint now returns the chat-LLM fallback validator (was: `{}`). The MCP `remember` tool spreads `koshaDeps()`, so `remember` validates by default from now on — `formatRemember` already handles the `rejected` action, no web changes needed there.
2. Backfill files whose validator did not run are recorded `failed` (not "processed") and kept on disk — `nightly-sweep.sh --cleanup` would delete them otherwise (permanent data loss).
3. `captureTurns` distills even when no validator is configured, so the `unvalidated` count is honest.

---

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `src/schema.sql` | Modify | `memories.content_hash` column; `memory_edges` table + indexes |
| `scripts/migrate.ts` | Modify | `ALTER TABLE memories ADD COLUMN IF NOT EXISTS content_hash` |
| `tests/schema.test.ts`, `tests/migrate.test.ts` | Modify | Assert the new schema + migration order |
| `src/edges.ts` | Create | `linkStored`: derives-from + related edge emission |
| `tests/edges.test.ts` | Create | Edge emission tests |
| `src/capture.ts` | Modify | Text input, internal chunking, three-way outcome, optional log sink |
| `tests/capture.test.ts` | Modify | Three-way outcome tests |
| `web/src/app/api/capture/route.ts` | Modify | New `captureTurns` signature, `unvalidated` in response, best-effort `linkStored` |
| `src/llm.ts` | Modify | Export `chatJson` |
| `src/validator.ts` | Modify | `createFallbackValidator` (chat-LLM gate) |
| `src/decision-deps.ts` | Modify | Resolve fallback when endpoint unset |
| `tests/decision-deps.test.ts`, `tests/validator.test.ts` | Modify | Fallback resolution + gate tests |
| `src/remember.ts` | Modify | Stamp `content_hash` on insert |
| `tests/remember.test.ts` | Modify | Hash assertion |
| `scripts/backfill.ts` | Modify | Migrate onto `captureTurns`; packet-id-aware record/cleanup; edge emission |
| `tests/backfill.test.ts` | Modify | Updated + new backfill tests |

---

### Task 1: Schema — `memory_edges` table + `content_hash` column

**Files:**
- Modify: `src/schema.sql`
- Modify: `scripts/migrate.ts`
- Test: `tests/schema.test.ts`, `tests/migrate.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to the `describe("schema")` block in `tests/schema.test.ts`:

```ts
it("declares content_hash on memories", () => {
  expect(schema).toMatch(/content_hash\s+text/);
});

it("declares the link-edge table with kind checks and unique emission guards", () => {
  expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS memory_edges \(/);
  expect(schema).toMatch(/kind\s+text NOT NULL CHECK \(kind IN \('related', 'derives-from'\)\)/);
  expect(schema).toMatch(/memory_edges_related_uniq/);
  expect(schema).toMatch(/memory_edges_derives_uniq/);
});
```

Append to `tests/migrate.test.ts` (inside the existing `describe`):

```ts
it("adds content_hash after the schema has created memories (fresh-DB safe)", async () => {
  const db = new FakeDb();
  await runMigrations(db, 768);
  const sqls = db.calls.map((c) => c.sql);
  const create = sqls.findIndex((s) => s.includes("CREATE TABLE IF NOT EXISTS memories"));
  const alter = sqls.findIndex((s) => s.includes("ADD COLUMN IF NOT EXISTS content_hash"));
  expect(create).toBeGreaterThan(-1);
  expect(alter).toBeGreaterThan(create);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/schema.test.ts tests/migrate.test.ts`
Expected: FAIL — no `content_hash`, no `memory_edges`.

- [ ] **Step 3: Add the column to `src/schema.sql`**

In the `memories` CREATE TABLE, add one line after `content text NOT NULL,`:

```sql
  content_hash text,
```

- [ ] **Step 4: Add `memory_edges` to `src/schema.sql`**

After the `backfilled_files` block (the FK references require the table to exist first), append:

```sql
-- Link edges (Phase 3 / B1): related = memory→memory; derives-from =
-- memory→source packet (backfilled_files row). Supersession stays the
-- memories.superseded_by column — single source of truth, no supersedes edge.
CREATE TABLE IF NOT EXISTS memory_edges (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_id      uuid NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  to_memory_id uuid REFERENCES memories(id) ON DELETE CASCADE,
  to_packet_id uuid REFERENCES backfilled_files(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('related', 'derives-from')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((to_memory_id IS NULL) <> (to_packet_id IS NULL)),
  CHECK ((kind = 'related') = (to_memory_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS memory_edges_from ON memory_edges (from_id);
CREATE INDEX IF NOT EXISTS memory_edges_to_memory ON memory_edges (to_memory_id);
CREATE INDEX IF NOT EXISTS memory_edges_to_packet ON memory_edges (to_packet_id);
-- Idempotent edge emission: retries must not double-insert.
CREATE UNIQUE INDEX IF NOT EXISTS memory_edges_related_uniq ON memory_edges (from_id, to_memory_id) WHERE kind = 'related';
CREATE UNIQUE INDEX IF NOT EXISTS memory_edges_derives_uniq ON memory_edges (from_id, to_packet_id) WHERE kind = 'derives-from';
```

- [ ] **Step 5: Add the migration to `scripts/migrate.ts`**

In `runMigrations`, after the `bio` ALTER:

```ts
await db.query("ALTER TABLE memories ADD COLUMN IF NOT EXISTS content_hash text");
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `npx vitest run tests/schema.test.ts tests/migrate.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/schema.sql scripts/migrate.ts tests/schema.test.ts tests/migrate.test.ts
git commit -m "feat(schema): memory_edges table + memories.content_hash (Phase 3 / B1)"
```

---

### Task 2: `linkStored` edge emitter

**Files:**
- Create: `src/edges.ts`
- Create: `tests/edges.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/edges.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { linkStored } from "../src/edges";
import { FakeDb } from "./fakes";

const edges = (db: FakeDb) => db.calls.filter((c) => c.sql.includes("INSERT INTO memory_edges"));

describe("linkStored", () => {
  it("does nothing for zero memories", async () => {
    const db = new FakeDb();
    await linkStored(db, "p1", []);
    expect(db.calls).toHaveLength(0);
  });

  it("emits derives-from for every memory when a packet is given", async () => {
    const db = new FakeDb();
    await linkStored(db, "p1", ["m1", "m2"]);
    const derives = edges(db).filter((c) => c.params?.[2] === "derives-from");
    expect(derives.map((c) => c.params)).toEqual([
      ["m1", "p1", "derives-from"],
      ["m2", "p1", "derives-from"],
    ]);
  });

  it("links memories whose embedding cosine clears the threshold", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id, embedding")) return [
        { id: "m1", embedding: "[1,0]" },
        { id: "m2", embedding: "[0.9,0.1]" },
        { id: "m3", embedding: "[0,1]" },
      ];
      return [];
    });
    await linkStored(db, null, ["m1", "m2", "m3"]);
    const related = edges(db).filter((c) => c.params?.[2] === "related");
    expect(related.map((c) => c.params)).toEqual([["m1", "m2", "related"]]);
  });

  it("links at exactly the threshold (cosine >= 0.8)", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("SELECT id, embedding")) return [
        { id: "m1", embedding: "[1,0]" },
        { id: "m2", embedding: "[0.8,0.6]" },
      ];
      return [];
    });
    await linkStored(db, null, ["m1", "m2"]);
    expect(edges(db)).toHaveLength(1);
  });

  it("skips the embedding query for a single memory", async () => {
    const db = new FakeDb();
    await linkStored(db, null, ["m1"]);
    expect(db.calls.some((c) => c.sql.includes("SELECT id, embedding"))).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/edges.test.ts`
Expected: FAIL — `src/edges.ts` does not exist.

- [ ] **Step 3: Create `src/edges.ts`**

```ts
import type { Db } from "./db";

/** related edge threshold (spec §B1): same-source insights with embedding
 *  cosine >= 0.8 link. B2 traverses these. */
export const RELATED_MIN_COSINE = 0.8;

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * Link freshly stored insights: derives-from memory→source packet for every
 * stored insight, related memory↔memory for same-call insights with cosine
 * >= RELATED_MIN_COSINE. Best-effort: callers wrap in try/catch — a lost edge
 * never fails the ingest (B2 can re-derive from memories + packets).
 */
export async function linkStored(db: Db, packetId: string | null, memoryIds: string[]): Promise<void> {
  if (memoryIds.length === 0) return;
  if (packetId) {
    for (const id of memoryIds) {
      await db.query(
        `INSERT INTO memory_edges (from_id, to_packet_id, kind)
         VALUES ($1, $2, 'derives-from')
         ON CONFLICT (from_id, to_packet_id) WHERE kind = 'derives-from' DO NOTHING`,
        [id, packetId],
      );
    }
  }
  if (memoryIds.length < 2) return;
  const rows = await db.query<{ id: string; embedding: string }>(
    "SELECT id, embedding::text FROM memories WHERE id = ANY($1::uuid[])",
    [memoryIds],
  );
  const vecs = rows.map((row) => ({ id: row.id, vector: JSON.parse(row.embedding) as number[] }));
  for (let i = 0; i < vecs.length; i += 1) {
    for (let j = i + 1; j < vecs.length; j += 1) {
      if (cosine(vecs[i].vector, vecs[j].vector) < RELATED_MIN_COSINE) continue;
      await db.query(
        `INSERT INTO memory_edges (from_id, to_memory_id, kind)
         VALUES ($1, $2, 'related')
         ON CONFLICT (from_id, to_memory_id) WHERE kind = 'related' DO NOTHING`,
        [vecs[i].id, vecs[j].id],
      );
    }
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/edges.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/edges.ts tests/edges.test.ts
git commit -m "feat(edges): linkStored — derives-from + related edge emission"
```

---

### Task 3: `captureTurns` — text input, internal chunking, three-way outcome

**Files:**
- Modify: `src/capture.ts`
- Test: `tests/capture.test.ts`
- Modify: `web/src/app/api/capture/route.ts`

- [ ] **Step 1: Rewrite `tests/capture.test.ts`**

Replace the whole file with:

```ts
import { describe, expect, it, vi } from "vitest";
import { captureTurns } from "../src/capture";

const turns = [
  { role: "user" as const, text: "books close on the 5th" },
  { role: "assistant" as const, text: "noted" },
];
const rememberOk = async () => ({ action: "inserted" as const, id: "m1" });
const keep = { keep: true, category: "fact" as const, probability: 0.9 };
const reject = { keep: false, category: "fact" as const, probability: 0.1 };

describe("captureTurns", () => {
  it("distills, validates, remembers survivors", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "books close on the 5th" }], validate: async () => [keep], remember },
      { turns },
    );
    expect(outcome).toEqual({ stored: [{ action: "inserted", id: "m1" }], rejected: 0, unvalidated: 0 });
    expect(remember).toHaveBeenCalledWith("fact", "books close on the 5th");
  });

  it("drops candidates the validator rejects", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }, { category: "fact", content: "b" }], validate: async () => [reject, keep], remember },
      { turns },
    );
    expect(outcome).toEqual({ stored: [{ action: "inserted", id: "m1" }], rejected: 1, unvalidated: 0 });
    expect(remember).toHaveBeenCalledTimes(1);
  });

  it("reports everything unvalidated when the validator throws (outage)", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      {
        distill: async () => [{ category: "fact", content: "a" }],
        validate: async () => {
          throw new Error("outage");
        },
        remember,
      },
      { turns },
    );
    expect(outcome).toEqual({ stored: [], rejected: 0, unvalidated: 1 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("reports candidates unvalidated when no validator is configured (never store unchecked)", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns({ distill: async () => [{ category: "fact", content: "x" }], remember }, { turns });
    expect(outcome).toEqual({ stored: [], rejected: 0, unvalidated: 1 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("reports everything unvalidated when the validator returns fewer results than sent", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }, { category: "fact", content: "b" }], validate: async () => [keep], remember },
      { turns },
    );
    expect(outcome).toEqual({ stored: [], rejected: 0, unvalidated: 2 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("empty turns are a no-op", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "x" }], validate: async () => [keep], remember },
      { turns: [] },
    );
    expect(outcome).toEqual({ stored: [], rejected: 0, unvalidated: 0 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("distills plain text in chunks — callers never chunk", async () => {
    const sizes: number[] = [];
    const para = "x".repeat(40_000);
    const outcome = await captureTurns(
      {
        distill: async (text) => {
          sizes.push(text.length);
          return [];
        },
        remember: rememberOk,
      },
      { text: `${para}\n\n${para}` },
    );
    expect(sizes).toEqual([40_000, 40_000]);
    expect(outcome).toEqual({ stored: [], rejected: 0, unvalidated: 0 });
  });

  it("distills and stores plain text input", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "howto", content: "Mail items are chunked before distilling" }], validate: async () => [keep], remember },
      { text: "A Gmail item body." },
    );
    expect(outcome.stored).toHaveLength(1);
    expect(remember).toHaveBeenCalledWith("howto", "Mail items are chunked before distilling");
  });

  it("turns take precedence over text when both are present", async () => {
    let distilled = "";
    await captureTurns(
      {
        distill: async (text) => {
          distilled = text;
          return [];
        },
        remember: rememberOk,
      },
      { turns, text: "ignored" },
    );
    expect(distilled).toBe("user: books close on the 5th\n\nassistant: noted");
  });

  it("logs rejects to the provided sink", async () => {
    const lines: string[] = [];
    await captureTurns(
      {
        distill: async () => [{ category: "fact", content: "transient" }],
        validate: async () => [reject],
        remember: rememberOk,
        log: (line) => lines.push(line),
      },
      { turns },
    );
    expect(lines).toEqual(["[validate] rejected (0.10): transient"]);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/capture.test.ts`
Expected: FAIL — old signature/behavior.

- [ ] **Step 3: Rewrite `src/capture.ts`**

Replace the whole file with:

```ts
import type { Distiller } from "./llm";
import type { RememberResult } from "./remember";
import { chunkText } from "./session";
import type { Category } from "./types";
import type { Validator } from "./validator";

/** One validate() call per this many candidates. */
export const VALIDATE_BATCH = 10;

export interface CaptureTurn {
  role: "user" | "assistant";
  text: string;
}

/** Turns (transcript) or plain text (mail item, doc). Plain text is chunked
 *  internally — callers never chunk (spec §B1). */
export interface CaptureInput {
  turns?: CaptureTurn[];
  text?: string;
}

export interface CaptureDeps {
  distill: Distiller;
  validate?: Validator;
  /** One call per surviving candidate; the caller fixes entity + provenance. */
  remember: (category: Category, content: string) => Promise<RememberResult>;
  /** Optional log sink (backfill logs per-candidate rejects). */
  log?: (line: string) => void;
}

/** Three-way outcome (spec §B1): stored / rejected (validator ran and said
 *  no) / unvalidated (validator absent or outage — never stored, caller keeps
 *  the source for retry). */
export interface CaptureOutcome {
  stored: RememberResult[];
  rejected: number;
  unvalidated: number;
}

function turnsToText(turns: CaptureTurn[]): string {
  return turns
    .filter((turn) => turn.text.trim())
    .map((turn) => `${turn.role}: ${turn.text.trim()}`)
    .join("\n\n");
}

/**
 * Live capture: distill a turn (or plain text), validate, drop what fails,
 * remember the rest. Curation invariant: never store unvalidated candidates —
 * a validator outage (throw, or fewer results than sent) makes the whole call
 * unvalidated, because remember() alone would keep every candidate when
 * validation fails and an outage must not become a firehose.
 */
export async function captureTurns(deps: CaptureDeps, input: CaptureInput): Promise<CaptureOutcome> {
  const source = input.turns?.length ? turnsToText(input.turns) : (input.text ?? "");
  const chunks = chunkText(source);
  if (chunks.length === 0) return { stored: [], rejected: 0, unvalidated: 0 };
  const candidates: { category: Category; content: string }[] = [];
  for (const chunk of chunks) {
    candidates.push(...(await deps.distill(chunk)));
  }
  if (candidates.length === 0) return { stored: [], rejected: 0, unvalidated: 0 };
  if (!deps.validate) return { stored: [], rejected: 0, unvalidated: candidates.length };
  const validated: { category: Category; content: string }[] = [];
  try {
    for (let i = 0; i < candidates.length; i += VALIDATE_BATCH) {
      const batch = candidates.slice(i, i + VALIDATE_BATCH);
      const results = await deps.validate(batch.map((c) => ({ category: c.category, content: c.content })));
      if (results.length !== batch.length) throw new Error("validator returned fewer results than sent");
      batch.forEach((candidate, j) => {
        if (results[j].keep) {
          validated.push({ category: results[j].category, content: candidate.content });
        } else {
          deps.log?.(`[validate] rejected (${results[j].probability.toFixed(2)}): ${candidate.content}`);
        }
      });
    }
  } catch {
    return { stored: [], rejected: 0, unvalidated: candidates.length };
  }
  const stored: RememberResult[] = [];
  for (const item of validated) stored.push(await deps.remember(item.category, item.content));
  return { stored, rejected: candidates.length - validated.length, unvalidated: 0 };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/capture.test.ts`
Expected: PASS.

- [ ] **Step 5: Update `web/src/app/api/capture/route.ts`**

Replace the file with (new signature `{ turns }`, `unvalidated` in the response, best-effort `linkStored`):

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { koshaDeps } from "@/lib/kosha";
import { parseCapture } from "@/lib/validate";
import { captureTurns } from "@kosha/capture";
import { linkStored } from "@kosha/edges";
import { remember } from "@kosha/remember";

export async function POST(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const { turns, provenance } = parseCapture((await request.json()) as Record<string, unknown>);
    const deps = koshaDeps();
    const outcome = await captureTurns(
      {
        distill: deps.distill,
        validate: deps.validate,
        remember: (category, content) =>
          remember(
            {
              db: deps.db,
              cfg: deps.cfg,
              embed: deps.embed,
              judge: deps.judge,
              // Always "run": captureTurns never calls remember without a
              // validator. entity is passed explicitly — remember() defaults
              // entity to cfg.self, not provenance.by, and by must stay the
              // caller.
              provenance: { ...provenance, cwd: "", model: null, by: caller.entity, validation: "run" },
            },
            { category, content, entity: caller.entity },
          ),
      },
      { turns },
    );
    // Best-effort linkage (spec §B1): same-source insights get related edges;
    // a lost edge never fails the capture.
    try {
      await linkStored(deps.db, null, outcome.stored.map((r) => r.id));
    } catch {
      // ignore — B2 can re-derive edges from memories + provenance
    }
    return json({ stored: outcome.stored, rejected: outcome.rejected, unvalidated: outcome.unvalidated });
  } catch (error) {
    return errorResponse(error);
  }
}
```

- [ ] **Step 6: Verify web typecheck**

Run: `npm run typecheck`
Expected: PASS (web tsconfig maps `@kosha/*` to `../src/*`).

- [ ] **Step 7: Commit**

```bash
git add src/capture.ts tests/capture.test.ts web/src/app/api/capture/route.ts
git commit -m "feat(capture): plain-text input, internal chunking, three-way outcome"
```

---

### Task 4: Chat-LLM fallback validator + resolution

**Files:**
- Modify: `src/llm.ts` (export `chatJson`)
- Modify: `src/validator.ts`
- Modify: `src/decision-deps.ts`
- Test: `tests/decision-deps.test.ts`, `tests/validator.test.ts`

- [ ] **Step 1: Write the failing tests**

In `tests/decision-deps.test.ts`, change the import to `import { echoesFetch, fakeFetch } from "./fakes";` and replace the first test:

```ts
it("falls back to the chat-LLM validator when the endpoint is unset", async () => {
  const { impl, requests } = fakeFetch({
    choices: [{ message: { content: '{"items":[{"durability":0.9,"category":"fact"}]}' } }],
  });
  const deps = createDecisionDeps({ ...cfg, decisionEndpoint: undefined }, impl);
  expect(typeof deps.validate).toBe("function");
  expect(deps.judge).toBeUndefined();
  expect(deps.rerank).toBeUndefined();
  const out = await deps.validate!([{ category: "fact", content: "x" }]);
  expect(out[0]).toEqual({ keep: true, category: "fact", probability: 0.9 });
  expect(requests[0].url).toBe("http://llm/v1/chat/completions");
});
```

In `tests/validator.test.ts`, change the import to `import { createFallbackValidator, createValidator } from "../src/validator";` and `import { fakeFetch } from "./fakes";`, then append:

```ts
describe("createFallbackValidator", () => {
  const chat = (content: string) => fakeFetch({ choices: [{ message: { content } }] });

  it("asks one chat call per batch and gates durability at 0.5", async () => {
    const { impl, requests } = chat(
      '{"items":[{"durability":0.9,"category":"howto"},{"durability":0.2,"category":"fact"}]}',
    );
    const results = await createFallbackValidator(cfg, impl)([
      { category: "fact", content: "a" },
      { category: "fact", content: "b" },
    ]);
    expect(requests).toHaveLength(1);
    expect(results).toEqual([
      { keep: true, category: "howto", probability: 0.9 },
      { keep: false, category: "fact", probability: 0.2 },
    ]);
  });

  it("keeps the caller category when the model invents one", async () => {
    const { impl } = chat('{"items":[{"durability":0.9,"category":"vibe"}]}');
    const results = await createFallbackValidator(cfg, impl)([{ category: "lesson", content: "x" }]);
    expect(results[0].category).toBe("lesson");
  });

  it("throws on durability outside [0,1] (fail-closed)", async () => {
    const { impl } = chat('{"items":[{"durability":1.5,"category":"fact"}]}');
    await expect(createFallbackValidator(cfg, impl)([{ category: "fact", content: "x" }])).rejects.toThrow(/durability/);
  });

  it("throws when the reply has fewer items than sent (fail-closed)", async () => {
    const { impl } = chat('{"items":[{"durability":0.9,"category":"fact"}]}');
    await expect(
      createFallbackValidator(cfg, impl)([
        { category: "fact", content: "a" },
        { category: "fact", content: "b" },
      ]),
    ).rejects.toThrow(/count mismatch/);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/decision-deps.test.ts tests/validator.test.ts`
Expected: FAIL — `createFallbackValidator` does not exist; unset endpoint still returns `{}`.

- [ ] **Step 3: Export `chatJson` in `src/llm.ts`**

Change `async function chatJson(` to `export async function chatJson(`. No other change.

- [ ] **Step 4: Add the fallback validator to `src/validator.ts`**

Change the llm import to `import { chatJson, DURABILITY_CRITERIA, type LlmConfig } from "./llm";` and append:

```ts
const FALLBACK_SYSTEM = `You gate candidate memories for a curated company memory.
${DURABILITY_CRITERIA}
${CATEGORY_DESCRIPTION}
For each numbered item, decide durability (probability the memory is durable) and the best category.
Reply with JSON only: {"items":[{"durability":<number 0..1>,"category":"fact|lesson|howto"}]}
One entry per item, in the same order.`;

/**
 * Chat-LLM fallback validator (owner decision 2026-12-18): used when the
 * decision endpoint is unset, so a default install validates out of the box.
 * Fail-closed like the rest: any malformed reply throws — the caller stores
 * nothing and keeps the source for retry. The model's category wins when it
 * is a known Category; otherwise the caller's stands (the chat path has no
 * calibrated confidence to gate an override on).
 */
export function createFallbackValidator(cfg: LlmConfig, fetchImpl: typeof fetch = fetch): Validator {
  return async (items) => {
    if (items.length === 0) return [];
    const state = items.map((item, i) => `item_${i} [${item.category}]: ${item.content}`).join("\n");
    const body = (await chatJson(cfg, FALLBACK_SYSTEM, state, fetchImpl)) as { items?: unknown } | null;
    const list = body?.items;
    if (!Array.isArray(list) || list.length !== items.length) {
      throw new Error("fallback validator: reply item count mismatch");
    }
    return items.map((item, i) => {
      const entry = list[i] as { durability?: unknown; category?: unknown } | null;
      const durability = entry?.durability;
      if (typeof durability !== "number" || !Number.isFinite(durability) || durability < 0 || durability > 1) {
        throw new Error(`fallback validator: item ${i} durability outside [0,1]`);
      }
      const category =
        entry && typeof entry.category === "string" && CATEGORIES.includes(entry.category as Category)
          ? (entry.category as Category)
          : item.category;
      return { keep: durability >= DURABILITY_MIN, category, probability: durability };
    });
  };
}
```

- [ ] **Step 5: Resolve the fallback in `src/decision-deps.ts`**

Replace the whole file with:

```ts
import type { Judge } from "./llm";
import { createDecisionJudge } from "./decision-judge";
import { createReranker, type Reranker } from "./reranker";
import { createFallbackValidator, createValidator, type Validator } from "./validator";
import type { KoshaConfig } from "./config";

export interface DecisionDeps {
  validate?: Validator;
  judge?: Judge;
  rerank?: Reranker;
}

/** The three touchpoints in one place. The decision endpoint is the precision
 *  upgrade; without it the chat-LLM fallback validator still gates writes
 *  (owner decision 2026-12-18), so a default install validates out of the box. */
export function createDecisionDeps(cfg: KoshaConfig, fetchImpl?: typeof fetch): DecisionDeps {
  const fetch = fetchImpl ?? globalThis.fetch;
  if (!cfg.decisionEndpoint) return { validate: createFallbackValidator(cfg, fetch) };
  return {
    validate: createValidator(cfg, fetch),
    judge: createDecisionJudge(cfg, fetch),
    rerank: createReranker(cfg, fetch),
  };
}
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `npx vitest run tests/decision-deps.test.ts tests/validator.test.ts`
Expected: PASS. Then `npm test` for the full suite (the MCP remember path now validates by default — no web test touches it, but confirm).

- [ ] **Step 7: Commit**

```bash
git add src/llm.ts src/validator.ts src/decision-deps.ts tests/decision-deps.test.ts tests/validator.test.ts
git commit -m "feat(validator): chat-LLM fallback validator; decision layer validates by default"
```

---

### Task 5: `remember` — stamp `content_hash`

**Files:**
- Modify: `src/remember.ts`
- Test: `tests/remember.test.ts`

- [ ] **Step 1: Write the failing test**

Add to `tests/remember.test.ts` (inside the main `describe("remember")`), and add `import { createHash } from "node:crypto";` at the top:

```ts
it("stamps content_hash as sha256 of the stored content", async () => {
  const db = dbWith({});
  await remember(
    { db, cfg, embed, judge: async () => ({ action: "insert" }), provenance },
    { category: "fact", content: "new fact" },
  );
  const insert = db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
  expect(insert?.params?.[5]).toBe(createHash("sha256").update("new fact").digest("hex"));
});
```

(`content_hash` is the 6th INSERT column, so existing param-index assertions at 0–4 stay valid.)

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/remember.test.ts`
Expected: FAIL — `params[5]` is undefined.

- [ ] **Step 3: Update `src/remember.ts`**

Add `import { createHash } from "node:crypto";` at the top, and change the INSERT to:

```ts
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO memories (entity_id, category, content, embedding, provenance, content_hash)
       VALUES ($1, $2, $3, $4::vector, $5::jsonb, $6)
       RETURNING id`,
      [
        entityId,
        category,
        content,
        vectorLiteral(vector),
        JSON.stringify(provenance),
        createHash("sha256").update(content).digest("hex"),
      ],
    );
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/remember.test.ts`
Expected: PASS (all existing tests included).

- [ ] **Step 5: Commit**

```bash
git add src/remember.ts tests/remember.test.ts
git commit -m "feat(remember): stamp content_hash on insert"
```

---

### Task 6: Migrate backfill onto `captureTurns`

**Files:**
- Modify: `scripts/backfill.ts`
- Test: `tests/backfill.test.ts`

- [ ] **Step 1: Update `tests/backfill.test.ts`**

Apply these changes to the existing file (unchanged tests stay as-is):

1. Add to the imports: `import type { ValidateItem, ValidateResult, Validator } from "../src/validator";` and add the helper after `keepAll`… (there is no `keepAll` yet) — add after `goodSession`:

```ts
const keepAll: Validator = async (items: ValidateItem[]) =>
  items.map((): ValidateResult => ({ keep: true, category: "fact", probability: 0.9 }));
```

2. Replace `it("writes distilled memories with session provenance", ...)` with:

```ts
it("stores nothing and fails the file when no validator is configured", async () => {
  const f = sessionFile("s1.jsonl", goodSession);
  const { db } = deps([{ category: "fact", content: "a" }]);
  const summary = await runBackfill({ ...deps([{ category: "fact", content: "a" }]), db }, { files: [f], entity: "arjun", dryRun: false, machine: "omarchy" });
  expect(summary).toEqual({ inserted: 0, superseded: 0, duplicates: 0, rejected: 0, failed: 1, skipped: 0 });
  expect(db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
});

it("writes distilled memories with session provenance", async () => {
  const f = sessionFile("s1.jsonl", goodSession);
  const { db } = deps([{ category: "fact", content: "books close on the 5th" }]);
  const d = { ...deps([{ category: "fact", content: "books close on the 5th" }]), db, validate: keepAll };
  const summary = await runBackfill(d, { files: [f], entity: "arjun", dryRun: false, machine: "omarchy" });
  expect(summary.inserted).toBe(1);
  const insert = db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
  const provenance = JSON.parse(String(insert?.params?.[4]));
  expect(provenance.session_id).toBe("sess-1");
  expect(provenance.machine).toBe("omarchy");
  expect(provenance.cwd).toBe("/work");
  expect(provenance.validation).toBe("run");
});
```

3. `it("counts duplicates and supersessions separately", ...)`: add `validate: keepAll` to the deps object (the `...deps([...])` spread).

4. `it("records what each file yielded", ...)`: add `validate: keepAll` to the deps object.

5. The two format tests (`parses claude-format files when format=claude`, `parses opencode-format files when format=opencode`): add `validate: keepAll` to the deps object.

6. `it("cleanup keeps files whose tracking insert failed", ...)`: add `validate: keepAll` to the deps object.

7. Replace `it("cleanup unlinks processed files and keeps failed ones", ...)` with:

```ts
it("cleanup unlinks processed files and keeps failed ones", async () => {
  const ok = sessionFile("ok.jsonl", goodSession);
  const bad = sessionFile("bad.jsonl", goodSession);
  const db = new FakeDb((sql) => {
    if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
    if (sql.includes("INSERT INTO memories")) return [{ id: "m1" }];
    if (sql.includes("INSERT INTO backfilled_files")) return [{ id: "p1" }];
    return [];
  });
  let n = 0;
  const d = {
    ...deps([{ category: "fact" as const, content: "a" }], { db }),
    validate: keepAll,
    distill: async () => {
      n += 1;
      if (n === 2) throw new Error("llm down");
      return [{ category: "fact" as const, content: "a" }];
    },
  };
  await runBackfill(d, { files: [ok, bad], entity: "arjun", dryRun: false, machine: "omarchy", cleanup: true });
  expect(existsSync(ok)).toBe(false);
  expect(existsSync(bad)).toBe(true);
});
```

8. Append these new tests before the `describe("inferFormat")` block:

```ts
it("keeps unvalidated files for retry even with cleanup", async () => {
  const f = sessionFile("s1.jsonl", goodSession);
  const d = {
    ...deps([{ category: "fact", content: "a" }]),
    validate: async () => {
      throw new Error("llm down");
    },
    log: () => {},
  };
  const summary = await runBackfill(d, { files: [f], entity: "arjun", dryRun: false, machine: "omarchy", cleanup: true });
  expect(summary.failed).toBe(1);
  expect(summary.inserted).toBe(0);
  expect(existsSync(f)).toBe(true);
});

it("links stored insights to the packet and to each other", async () => {
  let memoryCalls = 0;
  const db = new FakeDb((sql) => {
    if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
    if (sql.includes("INSERT INTO memories")) return [{ id: memoryCalls++ === 0 ? "m1" : "m2" }];
    if (sql.includes("INSERT INTO backfilled_files")) return [{ id: "p1" }];
    if (sql.includes("SELECT id, embedding"))
      return [
        { id: "m1", embedding: "[1,0]" },
        { id: "m2", embedding: "[0.9,0.1]" },
      ];
    return [];
  });
  const d = {
    ...deps([{ category: "fact", content: "a" }, { category: "fact", content: "b" }], { db }),
    validate: keepAll,
  };
  const summary = await runBackfill(d, { files: [sessionFile("s1.jsonl", goodSession)], entity: "arjun", dryRun: false, machine: "omarchy" });
  expect(summary.inserted).toBe(2);
  const edgeCalls = db.calls.filter((c) => c.sql.includes("INSERT INTO memory_edges"));
  const derives = edgeCalls.filter((c) => c.params?.[2] === "derives-from");
  const related = edgeCalls.filter((c) => c.params?.[2] === "related");
  expect(derives.map((c) => c.params)).toEqual([
    ["m1", "p1", "derives-from"],
    ["m2", "p1", "derives-from"],
  ]);
  expect(related.map((c) => c.params)).toEqual([["m1", "m2", "related"]]);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/backfill.test.ts`
Expected: FAIL — backfill still uses the old loop.

- [ ] **Step 3: Rewrite `scripts/backfill.ts`**

Imports: remove `chunkText` from the `./session` import, remove `import type { Category } from "../src/types";`, remove `existsSync` from the `node:fs` import, and add:

```ts
import { captureTurns } from "../src/capture";
import { linkStored } from "../src/edges";
```

Delete the local `VALIDATE_BATCH` constant and its comment.

Replace `record` and the per-file loop inside `runBackfill` with:

```ts
  // Record what a file yielded; tracking is best-effort and never fails the
  // run. Returns the packet row id (the derives-from edge target) when the
  // tracking insert landed, else null: cleanup only unlinks files whose
  // tracking succeeded, so a failed insert keeps them for retry.
  const record = async (
    file: string,
    sha: string,
    sessionId: string | null,
    before: BackfillSummary,
    failed: boolean,
  ): Promise<string | null> => {
    if (options.dryRun) return null;
    if (!entityId) entityId = await resolveEntityId();
    if (!entityId) return null;
    try {
      const rows = await deps.db.query<{ id: string }>(
        `INSERT INTO backfilled_files (entity_id, sha256, path, session_id, inserted, superseded, duplicate, rejected, failed)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (entity_id, sha256) DO UPDATE SET
           path = EXCLUDED.path, session_id = EXCLUDED.session_id,
           inserted = EXCLUDED.inserted, superseded = EXCLUDED.superseded,
           duplicate = EXCLUDED.duplicate, rejected = EXCLUDED.rejected,
           failed = EXCLUDED.failed, processed_at = now()
         RETURNING id`,
        [
          entityId,
          sha,
          basename(file),
          sessionId,
          summary.inserted - before.inserted,
          summary.superseded - before.superseded,
          summary.duplicates - before.duplicates,
          summary.rejected - before.rejected,
          failed,
        ],
      );
      return rows[0]?.id ?? null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`tracking failed for ${file}: ${message}`);
      return null;
    }
  };

  for (const file of options.files) {
    const before = { ...summary };
    let sha = "";
    try {
      const content = readFileSync(file, "utf8");
      sha = createHash("sha256").update(content).digest("hex");
      if (entityId && !options.dryRun) {
        const seen = await deps.db.query(
          "SELECT 1 FROM backfilled_files WHERE entity_id = $1 AND sha256 = $2 AND NOT failed",
          [entityId, sha],
        );
        if (seen.length > 0) {
          summary.skipped += 1;
          log(`skip ${file}: already processed`);
          if (options.cleanup && !options.dryRun) rmSync(file, { force: true });
          continue;
        }
      }
      const format = options.format ?? inferFormat(file, options.entity);
      const parse =
        format === "claude" ? parseClaudeText : format === "opencode" ? parseOpencodeText : parseSessionText;
      const doc = parse(content, basename(file, ".jsonl"));
      // One write path: captureTurns (gated, three-way outcome). It chunks
      // internally — callers never chunk (spec §B1).
      const outcome = await captureTurns(
        {
          distill: deps.distill,
          validate: deps.validate,
          log,
          remember: (category, candidate) =>
            options.dryRun
              ? (log(`[dry-run] ${category}: ${candidate}`),
                Promise.resolve({ action: "inserted" as const, id: "dry-run" }))
              : remember(
                  {
                    db: deps.db,
                    cfg: deps.cfg,
                    embed: deps.embed,
                    judge: deps.judge,
                    // captureTurns only calls remember after the validator
                    // kept the candidate, so the stamp is always "run".
                    provenance: {
                      session_id: doc.sessionId,
                      machine: options.machine,
                      cwd: doc.cwd,
                      model: doc.model,
                      validation: "run",
                    },
                  },
                  { category, content: candidate, entity: options.entity },
                ),
        },
        { text: doc.text },
      );
      for (const result of outcome.stored) {
        if (result.action === "inserted") summary.inserted += 1;
        else if (result.action === "superseded") summary.superseded += 1;
        else if (result.action === "duplicate") summary.duplicates += 1;
        else summary.rejected += 1;
      }
      summary.rejected += outcome.rejected;
      // Dry-run previews without gating: with no validator every candidate
      // would have been stored.
      if (options.dryRun && !deps.validate) summary.inserted += outcome.unvalidated;
      // An outage file is never recorded processed: --cleanup would delete it
      // (permanent data loss). It is recorded failed=true — evidence, and the
      // NOT-failed skip filter keeps it reprocessable.
      const outage = !options.dryRun && outcome.unvalidated > 0;
      if (outage) {
        summary.failed += 1;
        log(`failed ${file}: validator did not run — kept for retry`);
      }
      const packetId = await record(file, sha, doc.sessionId, before, outage);
      if (packetId && !outage) {
        try {
          await linkStored(deps.db, packetId, outcome.stored.map((result) => result.id));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          log(`link failed for ${file}: ${message}`);
        }
      }
      if (!outage) log(`ok ${file}: ${doc.sessionId}`);
      if (options.cleanup && !options.dryRun && packetId && !outage) rmSync(file, { force: true });
    } catch (error) {
      summary.failed += 1;
      const message = error instanceof Error ? error.message : String(error);
      log(`failed ${file}: ${message}`);
      if (sha) await record(file, sha, null, before, true);
    }
  }
```

`main()` is unchanged (its comment about the unset-fallback judge stays accurate; `decision.validate` is now always set via the Task 4 fallback).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/backfill.test.ts`
Expected: PASS.

- [ ] **Step 5: Full suite + typecheck**

Run: `npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add scripts/backfill.ts tests/backfill.test.ts
git commit -m "feat(backfill): migrate onto captureTurns; unvalidated files kept for retry; emit edges"
```

---

### Task 7: Phase verification

- [ ] **Step 1: Full gate**

Run: `npm test && npm run typecheck`
Expected: all green.

- [ ] **Step 2: Confirm phase boundaries held**

- Recall path untouched: `git diff main --stat -- src/recall.ts src/reranker.ts src/decision-judge.ts scripts/audit-recall.ts scripts/bench.ts` → empty.
- Connectors untouched: `git diff main --stat -- connectors/` → empty.
- One write path: `grep -rn "INSERT INTO memories" src/ scripts/` → only `src/remember.ts`.

- [ ] **Step 3: Log the phase completion**

```bash
git log --oneline main..HEAD
```

(Linear ZOS-378 is moved to In Progress → Done by the owner; nothing to push from here — branch stays local until review.)

---

## Self-review notes

- **Spec coverage (§B1):** memory_edges + content_hash (Task 1); one write path incl. text + internal chunking + three-way outcome (Task 3); backfill migrated, outage files kept for retry (Task 6); default install validates out of the box (Task 4); link edges derives-from + related ≥ 0.8 (Tasks 1–2, 6); migration reversible/additive (Task 1). Connectors (C2) and the rest of B are explicitly out of scope.
- **Type consistency:** `CaptureOutcome { stored, rejected, unvalidated }` used identically in capture.ts, route.ts (Task 3), backfill.ts (Task 6). `linkStored(db, packetId, memoryIds)` signature identical in edges.ts, route.ts, backfill.ts. `ValidateResult` shape unchanged.
- **Known behavior changes, intentional:** MCP `remember` now gates by default (fallback validator); backfill dry-run inserted-count semantics preserved via the `dryRun && !validate` line; empty-text backfill files now log `ok` instead of `skip` (same processing outcome).
- **Not tested (accepted):** live Postgres DDL (FakeDb only — migration is additive + idempotent); real cosine on 384-dim embeddings (unit cosine is exact); `npm run bench` (recall-only, untouched).