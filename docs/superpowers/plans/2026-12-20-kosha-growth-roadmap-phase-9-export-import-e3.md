# Kosha Growth Roadmap Phase 9 (E3): Export/Import + Redaction — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Per-entity export/import (JSONL + markdown, UUID-preserving, dedupe on active rows) plus admin-only redaction (`[redacted]` tombstone), with the dashboard never surfacing redacted originals, all verified in the CI backup drill.

**Architecture:** Shared logic lives in `src/` (testable with `FakeDb`), thin CLIs in `scripts/` follow the `scripts/sources.ts` `runCli` pattern, the redaction route follows the E2 admin-route pattern (`requireAgent` + `isAdmin`), and the redaction leak filters are one shared predicate applied to the two dashboard queries that show superseded content. The drill gains two legs: export/import roundtrip into a scratch DB behind a stub embeddings endpoint, and a redaction tombstone check.

**Tech Stack:** TypeScript, PostgreSQL (pgvector), Next.js 15 App Router, vitest, bash.

**Roadmap:** `docs/superpowers/plans/2026-12-19-kosha-growth-roadmap.md`

**Phase:** Phase 9: Durability & Growth — Export/Import + Redaction (E3)

---

## Requirements (from ticket ZOS-389)

1. **Export** one entity to JSONL or markdown (CLI `npm run export`).
2. **Import** from a JSONL file (CLI `npm run import`): dedupe on `(entity, content_hash)` among ACTIVE rows only — a superseded memory with identical text must not block a new active one; never update existing rows; re-embed on import; provenance preserved; keep original UUIDs (superseded chains reference memory ids).
3. **Redaction** (admin-only): supersede the memory with a `[redacted]` tombstone; recall and the dashboard never surface the original.
4. **CI**: drill covers export/import roundtrip + redaction tombstone.
5. **Docs**: the redaction limitation (original stays in DB until retention) documented honestly.

## Decisions locked (already researched — do not re-derive)

- `content_hash` column already exists (`migrations/0006_export_dedupe.sql`, nullable, `sha256(content)` filled at insert in `src/remember.ts`). **No migration needed.**
- Recall is active-only by default (`src/recall.ts` `filterClause(…, activeOnly = true)`; the recall route never passes `activeOnly=false`) → recall is already safe after redaction. No recall change.
- Graph API default is active-only (`web/src/lib/graph-query.ts`: `activeOnly: params.get("active") !== "0"`). Only `?active=0` shows superseded rows → needs the redaction filter.
- Dashboard surfaces that show superseded content: `web/src/lib/curation.ts` (superseded chains table) and `web/src/app/api/graph/route.ts` (`?active=0`). Both get the filter. Nothing else surfaces superseded content.
- `@kosha/*` resolves to `../src/*` via `web/tsconfig.json` paths — web can import `@kosha/redact` for the shared `[redacted]` marker.
- Dynamic-route pattern: `ctx: { params: Promise<{ id: string }> }` (see `web/src/app/api/users/[id]/route.ts`).
- CLI pattern: export `runCli(argv, deps)` from the script, test via `tests/*-cli.test.ts` with `FakeDb` (see `tests/sources-cli.test.ts`).
- Auth pattern for the redaction route: `requireAgent(await headers())` + `isAdmin(caller)` (E2 backup-route pattern; bearer-token compatible for the drill).

## Documented exclusions (do NOT build)

- **Byte-level erasure** — rejected: breaks append-only. Redaction is tombstone-only; the original row + content stay in the DB and in backups until retention expires. This is the honest limitation to document.
- **Re-judging on import** — import does not run the judge/validator (restored rows carry their original provenance). Documented exception to the "always judged" invariant.
- **Cross-entity import** — export/import is one entity at a time; no `--all` flag.
- **Markdown import** — markdown is human-readable only, never parsed back.
- **New memory statuses** — no `redacted` status; the tombstone is an `active` row whose content is exactly `[redacted]`, and the original becomes `superseded` with `superseded_by` pointing at it.
- **DB-level unique constraint** on `(entity_id, content_hash)` — the dedupe check is application-level; a unique index would fail on existing duplicate rows and is not asked for.
- **Graph canvas UI changes** — the canvas renders whatever `/api/graph` returns; only the SQL filter changes.

## File structure

| File | Action | Responsibility |
|---|---|---|
| `src/export-import.ts` | Create | `exportEntity`, `formatJsonl`, `formatMarkdown`, `importJsonl` + row parsing/validation |
| `tests/export-import.test.ts` | Create | Unit tests: export SQL/shape, formatters, import dedupe/uuid/chains/validation |
| `scripts/export.ts` | Create | Thin CLI: `--entity`, `--format`, `--out` |
| `scripts/import.ts` | Create | Thin CLI: `--file`; builds embedder from config |
| `tests/export-import-cli.test.ts` | Create | CLI arg validation + report line (FakeDb, no network) |
| `package.json` | Modify | `export` / `import` npm scripts |
| `src/redact.ts` | Create | `REDACTED_MARKER` + `redact()` (tombstone + supersede) |
| `tests/redact.test.ts` | Create | Tombstone insert, supersede, not-found error |
| `web/src/app/api/memories/[id]/redact/route.ts` | Create | Admin-only POST redaction endpoint |
| `web/src/app/api/memories/[id]/redact/routes.test.ts` | Create | 401/403/200/404 |
| `web/src/lib/curation.ts` | Modify | Exclude `[redacted]`-superseded rows from chains |
| `web/src/lib/curation.test.ts` | Modify | Assert the chains filter |
| `web/src/app/api/graph/route.ts` | Modify | Exclude `[redacted]` rows when `active=0` |
| `web/src/app/api/graph/routes.test.ts` | Create | Assert the filter present/absent per `active` param |
| `web/src/app/memories/page.tsx` | Modify | Compute `isAdmin(user)`, pass to `MemoryForm` |
| `web/src/components/memory-form.tsx` | Modify | Admin-only "Redact" button per result row |
| `scripts/backup-drill.sh` | Modify | Roundtrip leg (scratch DB + stub endpoint) + redaction leg |
| `.github/workflows/backup-drill.yml` | Modify | Point the drill's dummy `KOSHA_ENDPOINT` at the stub the drill starts |
| `docs/backup.md` | Modify | §Export/import + redaction section |
| `CONTEXT.md` | Modify | E3 bullet |

No migration files. The only workflow change is the dummy `KOSHA_ENDPOINT`
value: the E3 legs DO embed (redaction tombstone + import re-embed), so the
workflow now points at `http://localhost:8799` — the stub embeddings server
the drill itself starts inside the app container.

---

### Task 1: Worktree + plan doc + baseline

The worktree already exists at `../kosha-e3-export-import` on branch `phase-9-export-import-e3` (created off `origin/main` @ `6d3d28b`). This plan doc lives in it.

- [ ] **Step 1: Commit the plan doc on the branch**

```bash
cd /home/arjun/code/pi-packages/kosha-e3-export-import
git add docs/superpowers/plans/2026-12-20-kosha-growth-roadmap-phase-9-export-import-e3.md
git commit -m "docs: E3 export/import + redaction implementation plan"
```

- [ ] **Step 2: Verify the baseline is green**

Run: `npm test && npm run typecheck`
Expected: all tests pass (14 test files), typecheck clean. If the baseline is red, stop and report — do not build on a red tree.

---

### Task 2: `src/export-import.ts` — export + import library

**Files:**
- Create: `src/export-import.ts`
- Test: `tests/export-import.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/export-import.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { exportEntity, formatJsonl, formatMarkdown, importJsonl } from "../src/export-import";
import { FakeDb } from "./fakes";

const row = {
  id: "11111111-1111-4111-8111-111111111111",
  entity: "arjun",
  category: "fact",
  content: "Accounting closes on the 5th.",
  status: "active",
  superseded_by: null,
  provenance: { machine: "omarchy" },
  created_at: "2026-12-20T00:00:00Z",
  content_hash: "abc123",
};

describe("exportEntity", () => {
  it("queries the full chain per entity in created order", async () => {
    const db = new FakeDb(() => [
      { ...row, status: "superseded", superseded_by: "22222222-2222-4222-8222-222222222222" },
    ]);
    const rows = await exportEntity(db, "arjun");
    expect(rows[0].status).toBe("superseded");
    const call = db.calls[0];
    expect(call.sql).toContain("FROM memories m JOIN entities e");
    expect(call.sql).toContain("ORDER BY m.created_at");
    expect(call.params).toEqual(["arjun"]);
  });
});

describe("formatJsonl", () => {
  it("writes one JSON object per line with a trailing newline; empty export is empty", () => {
    expect(formatJsonl([row])).toBe(`${JSON.stringify(row)}\n`);
    expect(formatJsonl([])).toBe("");
  });
});

describe("formatMarkdown", () => {
  it("renders entity, counts and per-row fields", () => {
    const md = formatMarkdown([row]);
    expect(md).toContain("# kosha export — arjun");
    expect(md).toContain("1 memories (active: 1, superseded: 0)");
    expect(md).toContain("## fact — Accounting closes on the 5th.");
    expect(md).toContain("- id: 11111111-1111-4111-8111-111111111111");
    expect(md).toContain("- content_hash: abc123");
    expect(formatMarkdown([])).toBe("");
  });
});

describe("importJsonl", () => {
  const embed = async () => [0.1, 0.2, 0.3];

  function dbWith(handler: (sql: string, params?: unknown[]) => unknown[]): FakeDb {
    return new FakeDb((sql, params) => {
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      return handler(sql, params);
    });
  }

  it("inserts rows with original uuid, provenance, status and hash", async () => {
    const db = dbWith(() => []);
    const report = await importJsonl({ db, embed, agentNames: [] }, [JSON.stringify(row)]);
    expect(report).toEqual({ inserted: 1, duplicates: 0 });
    const insert = db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
    expect(insert?.params?.[0]).toBe(row.id);
    expect(insert?.params?.[3]).toBe(row.content);
    expect(JSON.parse(String(insert?.params?.[5]))).toEqual(row.provenance);
    expect(insert?.params?.[6]).toBe("active");
    expect(insert?.params?.[7]).toBe("abc123");
  });

  it("skips a row whose uuid or active hash already exists", async () => {
    const db = dbWith((sql) => {
      if (sql.includes("content_hash = $3")) return [{ id: "existing" }];
      return [];
    });
    const report = await importJsonl({ db, embed, agentNames: [] }, [JSON.stringify(row)]);
    expect(report).toEqual({ inserted: 0, duplicates: 1 });
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("wires superseded_by after insert, never touching pre-existing rows", async () => {
    const chain = {
      ...row,
      id: "33333333-3333-4333-8333-333333333333",
      status: "superseded",
      superseded_by: "44444444-4444-4444-8444-444444444444",
    };
    const db = dbWith((sql) => {
      if (sql.includes("= ANY($1::uuid[])")) return [{ id: chain.superseded_by }];
      return [];
    });
    const report = await importJsonl({ db, embed, agentNames: [] }, [JSON.stringify(chain)]);
    expect(report.inserted).toBe(1);
    const update = db.calls.find((c) => c.sql.includes("UPDATE memories SET superseded_by"));
    expect(update?.params).toEqual([chain.superseded_by, chain.id]);
  });

  it("remaps a deduped supersession target to the surviving row", async () => {
    // Two [redacted] tombstones share one content_hash (sha256 of the marker);
    // on re-import the second dedupes against the first, and the original it
    // superseded must wire to the SURVIVING tombstone, not the dead file uuid.
    const tombA = { ...row, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", content: "[redacted]", content_hash: "tombhash" };
    const tombB = { ...row, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", content: "[redacted]", content_hash: "tombhash" };
    const secretA = { ...row, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", content: "secret one", superseded_by: tombA.id };
    const secretB = { ...row, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", content: "secret two", superseded_by: tombB.id };
    const db = dbWith((sql, params) => {
      if (sql.includes("content_hash = $3")) {
        // tombB's uuid is new, but its hash matches tombA (just inserted, active).
        return params?.[0] === tombB.id ? [{ id: tombA.id }] : [];
      }
      return [];
    });
    const report = await importJsonl(
      { db, embed, agentNames: [] },
      [JSON.stringify(tombA), JSON.stringify(tombB), JSON.stringify(secretA), JSON.stringify(secretB)],
    );
    expect(report).toEqual({ inserted: 3, duplicates: 1 });
    const updates = db.calls.filter((c) => c.sql.includes("UPDATE memories SET superseded_by"));
    expect(updates.length).toBe(2);
    for (const u of updates) expect(u.params?.[0]).toBe(tombA.id);
  });

  it("rejects a dangling superseded_by target with a clear error", async () => {
    const db = dbWith(() => []);
    await expect(
      importJsonl(
        { db, embed, agentNames: [] },
        [JSON.stringify({ ...row, superseded_by: "99999999-9999-4999-8999-999999999999" })],
      ),
    ).rejects.toThrow(/superseded_by targets not found/);
  });

  it("rejects a bad line with its number", async () => {
    await expect(importJsonl({ db: new FakeDb(), embed, agentNames: [] }, ['{"id": "not-a-uuid"'])).rejects.toThrow(
      /line 1/,
    );
  });

  it("empty file is a no-op", async () => {
    const report = await importJsonl({ db: new FakeDb(), embed, agentNames: [] }, []);
    expect(report).toEqual({ inserted: 0, duplicates: 0 });
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/export-import.test.ts`
Expected: FAIL — `src/export-import.ts` does not exist.

- [ ] **Step 3: Write `src/export-import.ts`**

```typescript
import { createHash } from "node:crypto";
import { vectorLiteral, type Db } from "./db";
import { normalizeName, resolveEntity } from "./entities";
import type { Embedder } from "./embed";
import { CATEGORIES, type Category } from "./types";

/** One exported memory row (JSONL line / markdown entry). */
export interface ExportRow {
  id: string;
  entity: string;
  category: Category;
  content: string;
  status: "active" | "superseded";
  superseded_by: string | null;
  provenance: Record<string, unknown>;
  created_at: string;
  content_hash: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Full per-entity export: every row (active + superseded) in created order —
 *  the chains must survive a roundtrip, so superseded rows are included. */
export async function exportEntity(db: Db, entity: string): Promise<ExportRow[]> {
  return db.query<ExportRow>(
    `SELECT m.id, e.name AS entity, m.category, m.content, m.status,
            m.superseded_by::text AS superseded_by, m.provenance,
            m.created_at::text AS created_at, m.content_hash
       FROM memories m JOIN entities e ON e.id = m.entity_id
      WHERE e.name = $1
      ORDER BY m.created_at`,
    [normalizeName(entity)],
  );
}

export function formatJsonl(rows: ExportRow[]): string {
  if (rows.length === 0) return "";
  return rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
}

export function formatMarkdown(rows: ExportRow[]): string {
  if (rows.length === 0) return "";
  const lines: string[] = [
    `# kosha export — ${rows[0].entity}`,
    "",
    `${rows.length} memories (active: ${rows.filter((r) => r.status === "active").length}, superseded: ${rows.filter((r) => r.status === "superseded").length})`,
    "",
  ];
  for (const row of rows) {
    const heading = row.content.replace(/\s+/g, " ").trim();
    lines.push(`## ${row.category} — ${heading}`, "");
    lines.push(`- id: ${row.id}`);
    lines.push(`- status: ${row.status}`);
    if (row.superseded_by) lines.push(`- superseded_by: ${row.superseded_by}`);
    lines.push(`- created: ${row.created_at}`);
    lines.push(`- content_hash: ${row.content_hash ?? "-"}`);
    lines.push(`- provenance: ${JSON.stringify(row.provenance)}`, "");
  }
  return lines.join("\n");
}

export interface ImportReport {
  inserted: number;
  duplicates: number;
}

export interface ImportDeps {
  db: Db;
  embed: Embedder;
  agentNames: string[];
}

interface ParsedRow {
  id: string;
  entity: string;
  category: Category;
  content: string;
  status: "active" | "superseded";
  superseded_by: string | null;
  provenance: Record<string, unknown>;
  created_at: string;
  content_hash: string | null;
}

function parseRow(line: string, index: number): ParsedRow {
  const fail = (why: string): never => {
    throw new Error(`line ${index + 1}: ${why}`);
  };
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    fail("not valid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("must be a JSON object");
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== "string" || !UUID.test(row.id)) fail("id must be a uuid");
  if (typeof row.entity !== "string" || !row.entity.trim()) fail("entity must be a non-empty string");
  if (typeof row.category !== "string" || !CATEGORIES.includes(row.category as Category)) {
    fail("category must be fact/lesson/howto");
  }
  if (typeof row.content !== "string") fail("content must be a string");
  if (row.status !== "active" && row.status !== "superseded") fail("status must be active or superseded");
  if (
    row.superseded_by !== null &&
    (typeof row.superseded_by !== "string" || !UUID.test(row.superseded_by))
  ) {
    fail("superseded_by must be a uuid or null");
  }
  if (!row.provenance || typeof row.provenance !== "object" || Array.isArray(row.provenance)) {
    fail("provenance must be an object");
  }
  if (typeof row.created_at !== "string") fail("created_at must be an ISO string");
  if (
    row.content_hash !== undefined &&
    row.content_hash !== null &&
    typeof row.content_hash !== "string"
  ) {
    fail("content_hash must be a string or null");
  }
  return {
    id: row.id,
    entity: normalizeName(row.entity),
    category: row.category as Category,
    content: row.content,
    status: row.status,
    superseded_by: (row.superseded_by as string | null) ?? null,
    provenance: row.provenance as Record<string, unknown>,
    created_at: row.created_at,
    content_hash: typeof row.content_hash === "string" ? row.content_hash : null,
  };
}

/** Import a JSONL export (one row per line). All-or-nothing: one transaction;
 *  any bad line or FK violation rolls the whole file back.
 *
 *  Guarantees (spec §E3): original UUIDs kept (re-keying breaks superseded_by
 *  chains); dedupe on (entity, content_hash) among ACTIVE rows only — plus a
 *  uuid-exists guard so re-importing an already-imported file is a no-op, not
 *  a PK clash; never updates pre-existing rows; re-embeds every row;
 *  provenance preserved. No judge/validator: import does not re-judge
 *  (documented exception — restored rows carry their original provenance).
 *
 *  Edge case — a deduped supersession target is remapped, not lost: several
 *  `[redacted]` tombstones share one content_hash, so on re-import the second
 *  tombstone dedupes against the first and any original it superseded wires to
 *  the SURVIVING tombstone — never to the dead file uuid (FK-safe). */
export async function importJsonl(deps: ImportDeps, lines: string[]): Promise<ImportReport> {
  const parsed: ParsedRow[] = [];
  lines.forEach((line, index) => {
    if (line.trim() === "") return;
    parsed.push(parseRow(line, index));
  });
  if (parsed.length === 0) return { inserted: 0, duplicates: 0 };
  const { db, embed, agentNames } = deps;
  return db.transaction(async (tx) => {
    // Supersession targets must exist (in the file or the DB) or the wiring
    // UPDATE would hit the FK — fail with a clear message instead.
    const targets = new Set(parsed.filter((r) => r.superseded_by !== null).map((r) => r.superseded_by as string));
    const fileIds = new Set(parsed.map((r) => r.id));
    const unknown = [...targets].filter((t) => !fileIds.has(t));
    if (unknown.length > 0) {
      const existing = await tx.query<{ id: string }>(`SELECT id FROM memories WHERE id = ANY($1::uuid[])`, [unknown]);
      const known = new Set(existing.map((r) => r.id));
      const dangling = unknown.filter((t) => !known.has(t));
      if (dangling.length > 0) throw new Error(`superseded_by targets not found: ${dangling.join(", ")}`);
    }
    let inserted = 0;
    let duplicates = 0;
    const remap = new Map<string, string>(); // file id -> surviving db id, when deduped
    const wired: { id: string; superseded_by: string }[] = [];
    for (const row of parsed) {
      const entityId = await resolveEntity(tx, row.entity, agentNames);
      const hash = row.content_hash ?? createHash("sha256").update(row.content).digest("hex");
      const existing = await tx.query<{ id: string }>(
        `SELECT id FROM memories WHERE id = $1 OR (entity_id = $2 AND content_hash = $3 AND status = 'active') LIMIT 1`,
        [row.id, entityId, hash],
      );
      if (existing.length > 0) {
        duplicates += 1;
        remap.set(row.id, existing[0].id);
        continue;
      }
      const vector = await embed(row.content);
      await tx.query(
        `INSERT INTO memories (id, entity_id, category, content, embedding, provenance, status, content_hash, created_at)
         VALUES ($1, $2, $3, $4, $5::vector, $6::jsonb, $7, $8, $9)`,
        [row.id, entityId, row.category, row.content, vectorLiteral(vector), JSON.stringify(row.provenance), row.status, hash, row.created_at],
      );
      inserted += 1;
      if (row.superseded_by !== null) wired.push({ id: row.id, superseded_by: row.superseded_by });
    }
    // Wire chains after all inserts (targets exist by then). The UPDATE only
    // touches rows this import inserted — never pre-existing rows.
    for (const w of wired) {
      await tx.query(`UPDATE memories SET superseded_by = $1 WHERE id = $2 AND superseded_by IS NULL`, [
        remap.get(w.superseded_by) ?? w.superseded_by,
        w.id,
      ]);
    }
    return { inserted, duplicates };
  });
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/export-import.test.ts`
Expected: PASS (10 tests).

- [ ] **Step 5: Commit**

```bash
git add src/export-import.ts tests/export-import.test.ts
git commit -m "feat: per-entity export/import library (uuid-preserving, active-hash dedupe)"
```

---

### Task 3: CLIs — `scripts/export.ts`, `scripts/import.ts` + npm scripts

**Files:**
- Create: `scripts/export.ts`
- Create: `scripts/import.ts`
- Modify: `package.json` (scripts block)
- Test: `tests/export-import-cli.test.ts`

- [ ] **Step 1: Write the failing CLI tests**

Create `tests/export-import-cli.test.ts`:

```typescript
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli as runExportCli } from "../scripts/export";
import { runCli as runImportCli } from "../scripts/import";
import type { KoshaConfig } from "../src/config";
import { FakeDb } from "./fakes";

const cfg: KoshaConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  self: "arjun",
  agentNames: [],
  allowedDomains: [],
  recallMinScore: 2,
  recallFusionWeights: [1, 1],
};

const row = {
  id: "11111111-1111-4111-8111-111111111111",
  entity: "arjun",
  category: "fact",
  content: "Accounting closes on the 5th.",
  status: "active",
  superseded_by: null,
  provenance: { machine: "omarchy" },
  created_at: "2026-12-20T00:00:00Z",
  content_hash: "abc123",
};

describe("export CLI", () => {
  it("requires --entity and writes jsonl to --out", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kosha-export-"));
    const out = join(dir, "e.jsonl");
    const logged: string[] = [];
    const db = new FakeDb(() => [row]);
    const code = await runExportCli(["--entity", "arjun", "--format", "jsonl", "--out", out], {
      db,
      log: (line) => logged.push(line),
    });
    expect(code).toBe(0);
    expect(logged[0]).toContain("exported 1 memories");
    expect(readFileSync(out, "utf8")).toContain(JSON.stringify(row));
  });

  it("rejects a missing --entity", async () => {
    const logged: string[] = [];
    const code = await runExportCli([], { db: new FakeDb(), log: (line) => logged.push(line) });
    expect(code).toBe(1);
    expect(logged[0]).toContain("--entity is required");
  });
});

describe("import CLI", () => {
  it("requires --file and reports the import result", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kosha-import-"));
    const file = join(dir, "in.jsonl");
    writeFileSync(file, `${JSON.stringify(row)}\n`);
    const db = new FakeDb((sql) => {
      if (sql.includes("content_hash = $3")) return [{ id: "existing" }];
      return [];
    });
    const logged: string[] = [];
    const code = await runImportCli(["--file", file], { db, cfg, log: (line) => logged.push(line) });
    expect(code).toBe(0);
    expect(logged[0]).toBe("imported=0 duplicates=1");
  });

  it("rejects a missing --file", async () => {
    const logged: string[] = [];
    const code = await runImportCli([], { db: new FakeDb(), cfg, log: (line) => logged.push(line) });
    expect(code).toBe(1);
    expect(logged[0]).toContain("--file is required");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/export-import-cli.test.ts`
Expected: FAIL — the script modules do not exist.

- [ ] **Step 3: Write `scripts/export.ts`**

```typescript
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../src/config";
import { createDb, type Db } from "../src/db";
import { exportEntity, formatJsonl, formatMarkdown } from "../src/export-import";

interface CliDeps {
  db: Db;
  log: (line: string) => void;
}

function parseArgs(argv: string[]): Record<string, string> {
  const opts: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`--${key} needs a value`);
    opts[key] = value;
    i++;
  }
  return opts;
}

export async function runCli(argv: string[], deps: CliDeps): Promise<number> {
  try {
    const opts = parseArgs(argv);
    const entity = opts.entity;
    if (!entity) throw new Error("--entity is required");
    const format = opts.format ?? "jsonl";
    if (format !== "jsonl" && format !== "markdown") throw new Error("--format must be jsonl or markdown");
    const rows = await exportEntity(deps.db, entity);
    const out = format === "jsonl" ? formatJsonl(rows) : formatMarkdown(rows);
    if (opts.out) {
      writeFileSync(opts.out, out);
      deps.log(`exported ${rows.length} memories (${entity}, ${format}) -> ${opts.out}`);
    } else {
      process.stdout.write(out);
    }
    return 0;
  } catch (error) {
    deps.log(`export: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  try {
    process.exitCode = await runCli(process.argv.slice(2), { db, log: (line) => console.log(line) });
  } finally {
    await db.close();
  }
}
```

- [ ] **Step 4: Write `scripts/import.ts`**

```typescript
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../src/config";
import { createDb, type Db } from "../src/db";
import { createEmbedder } from "../src/embed";
import { importJsonl } from "../src/export-import";

interface CliDeps {
  db: Db;
  cfg: ReturnType<typeof loadConfig>;
  log: (line: string) => void;
}

function parseArgs(argv: string[]): Record<string, string> {
  const opts: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`--${key} needs a value`);
    opts[key] = value;
    i++;
  }
  return opts;
}

export async function runCli(argv: string[], deps: CliDeps): Promise<number> {
  try {
    const opts = parseArgs(argv);
    const file = opts.file;
    if (!file) throw new Error("--file is required");
    const lines = readFileSync(file, "utf8").split("\n");
    const report = await importJsonl(
      { db: deps.db, embed: createEmbedder(deps.cfg), agentNames: deps.cfg.agentNames },
      lines,
    );
    deps.log(`imported=${report.inserted} duplicates=${report.duplicates}`);
    return 0;
  } catch (error) {
    deps.log(`import: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  try {
    process.exitCode = await runCli(process.argv.slice(2), { db, cfg, log: (line) => console.log(line) });
  } finally {
    await db.close();
  }
}
```

- [ ] **Step 5: Add the npm scripts**

In `package.json`, add after `"backfill": "tsx scripts/backfill.ts",`:

```json
    "export": "tsx scripts/export.ts",
    "import": "tsx scripts/import.ts",
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npx vitest run tests/export-import-cli.test.ts`
Expected: PASS (4 tests). Note: the import CLI test never calls the network — the dedupe hit makes `createEmbedder` construct without any request.

- [ ] **Step 7: Commit**

```bash
git add scripts/export.ts scripts/import.ts tests/export-import-cli.test.ts package.json
git commit -m "feat: export/import CLIs (npm run export / npm run import)"
```

---

### Task 4: `src/redact.ts` — redaction library

**Files:**
- Create: `src/redact.ts`
- Test: `tests/redact.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/redact.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { REDACTED_MARKER, redact } from "../src/redact";
import { FakeDb } from "./fakes";

const provenance = { session_id: null, machine: "web", cwd: "", model: null, by: "admin@x.com" };

function redactDb(found: boolean): FakeDb {
  return new FakeDb((sql) => {
    if (sql.includes("SELECT id, entity_id, category")) {
      return found ? [{ id: "m1", entity_id: "e1", category: "fact" }] : [];
    }
    if (sql.includes("INSERT INTO memories")) return [{ id: "tomb1" }];
    return [];
  });
}

describe("redact", () => {
  it("appends a [redacted] tombstone and supersedes the original", async () => {
    const db = redactDb(true);
    const result = await redact({ db, embed: async () => [0.1, 0.2, 0.3], provenance }, "m1");
    expect(result).toEqual({ tombstoneId: "tomb1" });
    const insert = db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
    expect(insert?.params?.[2]).toBe(REDACTED_MARKER);
    expect(JSON.parse(String(insert?.params?.[4]))).toMatchObject({ by: "admin@x.com", dedup: "skipped" });
    const update = db.calls.find((c) => c.sql.includes("UPDATE memories SET status"));
    expect(update?.params).toEqual(["tomb1", "m1"]);
  });

  it("throws when the memory is missing or already superseded", async () => {
    await expect(
      redact({ db: redactDb(false), embed: async () => [0.1], provenance }, "m1"),
    ).rejects.toThrow(/not found or already superseded/);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/redact.test.ts`
Expected: FAIL — `src/redact.ts` does not exist.

- [ ] **Step 3: Write `src/redact.ts`**

```typescript
import { createHash } from "node:crypto";
import { vectorLiteral, type Db } from "./db";
import type { Embedder } from "./embed";
import type { Category } from "./types";

/** The tombstone marker: a redacted memory is superseded by a row whose
 *  content is exactly this (spec §E3 — active-view erasure). */
export const REDACTED_MARKER = "[redacted]";

export interface RedactDeps {
  db: Db;
  embed: Embedder;
  provenance: { session_id: string | null; machine: string; cwd: string; model: null; by?: string };
}

/** Admin-only redaction: append a `[redacted]` tombstone and supersede the
 *  original. The original row is never modified except status/superseded_by —
 *  its content stays in the DB and backups until retention expires (honest
 *  limitation; byte-level erasure would break append-only). */
export async function redact(deps: RedactDeps, memoryId: string): Promise<{ tombstoneId: string }> {
  const rows = await deps.db.query<{ id: string; entity_id: string; category: Category }>(
    `SELECT id, entity_id, category FROM memories WHERE id = $1 AND status = 'active'`,
    [memoryId],
  );
  if (rows.length === 0) throw new Error("memory not found or already superseded");
  const row = rows[0];
  const vector = await deps.embed(REDACTED_MARKER);
  return deps.db.transaction(async (tx) => {
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO memories (entity_id, category, content, embedding, provenance, content_hash)
       VALUES ($1, $2, $3, $4::vector, $5::jsonb, $6) RETURNING id`,
      [
        row.entity_id,
        row.category,
        REDACTED_MARKER,
        vectorLiteral(vector),
        JSON.stringify({ ...deps.provenance, dedup: "skipped", validation: "skipped" }),
        createHash("sha256").update(REDACTED_MARKER).digest("hex"),
      ],
    );
    const tombstoneId = inserted[0].id;
    await tx.query(
      `UPDATE memories SET status = 'superseded', superseded_by = $1, updated_at = now()
        WHERE id = $2 AND status = 'active'`,
      [tombstoneId, memoryId],
    );
    return { tombstoneId };
  });
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/redact.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/redact.ts tests/redact.test.ts
git commit -m "feat: redaction library ([redacted] tombstone + supersede)"
```

---

### Task 5: Web redaction route — `POST /api/memories/[id]/redact`

**Files:**
- Create: `web/src/app/api/memories/[id]/redact/route.ts`
- Test: `web/src/app/api/memories/[id]/redact/routes.test.ts`

- [ ] **Step 1: Write the failing route tests**

Create `web/src/app/api/memories/[id]/redact/routes.test.ts`:

```typescript
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { requireAgent } from "@/lib/agent-auth";
import { redact } from "@kosha/redact";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/agent-auth", () => ({ requireAgent: vi.fn() }));
vi.mock("@/lib/kosha", () => ({ koshaDeps: vi.fn(() => ({ db: {}, embed: async () => [0.1] })) }));
vi.mock("@kosha/redact", () => ({ redact: vi.fn() }));

const agent = { entity: "drill", email: "drill@kosha.local", viaToken: true };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = () => POST(new Request("http://localhost/api/memories/x/redact", { method: "POST" }), ctx("m1"));

describe("redact API (Phase 9 / E3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(requireAgent).mockResolvedValue(agent);
    vi.mocked(redact).mockResolvedValue({ tombstoneId: "t1" });
  });

  it("rejects anonymous callers", async () => {
    vi.mocked(requireAgent).mockResolvedValue(null);
    expect((await post()).status).toBe(401);
  });

  it("rejects non-admins with 403", async () => {
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    expect((await post()).status).toBe(403);
    expect(redact).not.toHaveBeenCalled();
  });

  it("redacts and reports the tombstone", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, tombstoneId: "t1" });
    expect(redact).toHaveBeenCalledOnce();
  });

  it("404s when the memory is missing or already superseded", async () => {
    vi.mocked(redact).mockRejectedValue(new Error("memory not found or already superseded"));
    expect((await post()).status).toBe(404);
  });

  it("500s when redaction fails for another reason", async () => {
    vi.mocked(redact).mockRejectedValue(new Error("embed endpoint down"));
    expect((await post()).status).toBe(500);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd web && npx vitest run src/app/api/memories`
Expected: FAIL — the route module does not exist.

- [ ] **Step 3: Write the route**

Create `web/src/app/api/memories/[id]/redact/route.ts`:

```typescript
import { headers } from "next/headers";
import { json } from "@/lib/http";
import { isAdmin } from "@/lib/admin";
import { requireAgent } from "@/lib/agent-auth";
import { koshaDeps } from "@/lib/kosha";
import { redact } from "@kosha/redact";

/** Admin-only redaction (Phase 9 / E3): supersede a memory with a
 *  `[redacted]` tombstone — the active view loses it; the original row stays
 *  in the DB until retention expires (docs/backup.md §Export/import). */
export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  if (!isAdmin(caller)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  const { id } = await ctx.params;
  const { db, embed } = koshaDeps();
  try {
    const result = await redact(
      { db, embed, provenance: { session_id: null, machine: "web", cwd: "", model: null, by: caller.email } },
      id,
    );
    return json({ ok: true, tombstoneId: result.tombstoneId });
  } catch (error) {
    // 404 only for the library's not-found case; anything else (embed/DB
    // outage) is a 500 — a catch-all 404 would hide real failures.
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("not found or already superseded")) {
      return json({ error: "memory not found or already superseded" }, 404);
    }
    return json({ error: `redact failed: ${message}` }, 500);
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd web && npx vitest run src/app/api/memories`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add web/src/app/api/memories
git commit -m "feat: admin redaction endpoint POST /api/memories/[id]/redact"
```

---

### Task 6: Dashboard leak filters — curation chains + graph `?active=0`

**Files:**
- Modify: `web/src/lib/curation.ts`
- Modify: `web/src/lib/curation.test.ts`
- Modify: `web/src/app/api/graph/route.ts`
- Create: `web/src/app/api/graph/routes.test.ts`

- [ ] **Step 1: Extend `curation.test.ts` with the failing filter assertion**

In `web/src/lib/curation.test.ts`, add inside the `describe("curationStats", …)` block:

```typescript
  it("excludes rows redacted by a [redacted] tombstone from chains", async () => {
    const { pool, calls } = fakePool(() => []);
    await curationStats(pool);
    const chains = calls.find((sql) => sql.includes("superseded_by"));
    expect(chains).toContain("s.content <> $1");
  });
```

- [ ] **Step 2: Run to verify the new test fails**

Run: `cd web && npx vitest run src/lib/curation.test.ts`
Expected: FAIL — the chains SQL has no filter yet.

- [ ] **Step 3: Add the filter to `curation.ts`**

Add the import at the top of `web/src/lib/curation.ts`:

```typescript
import { REDACTED_MARKER } from "@kosha/redact";
```

Replace the chains query (the `pool.query<SupersededRow>(...)` inside `Promise.all`):

```typescript
    pool.query<SupersededRow>(
      `SELECT m.id, m.content, m.superseded_by, s.status AS successor_status
         FROM memories m LEFT JOIN memories s ON s.id = m.superseded_by
        WHERE m.status = 'superseded'
          AND (s.content IS NULL OR s.content <> $1)
        ORDER BY m.created_at DESC`,
      [REDACTED_MARKER],
    ),
```

- [ ] **Step 4: Write the failing graph route test**

Create `web/src/app/api/graph/routes.test.ts`:

```typescript
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";
import { getUser } from "@/lib/session";
import { koshaDeps } from "@/lib/kosha";

let memoriesSql = "";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/session", () => ({ getUser: vi.fn() }));
vi.mock("@/lib/kosha", () => ({
  koshaDeps: vi.fn(() => ({
    db: {
      query: async (sql: string) => {
        if (sql.includes("row_number")) memoriesSql = sql;
        return [];
      },
    },
  })),
}));

describe("graph API redaction filter (Phase 9 / E3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    memoriesSql = "";
    vi.mocked(getUser).mockResolvedValue({ id: "u1", name: "u", email: "u@x.com", entity: "u" });
  });

  it("excludes [redacted]-superseded rows when active=0", async () => {
    const res = await GET(new Request("http://localhost/api/graph?active=0"));
    expect(res.status).toBe(200);
    expect(memoriesSql).toContain("NOT EXISTS");
    expect(memoriesSql).toContain("[redacted]");
  });

  it("keeps the plain active-only filter when active is not 0", async () => {
    await GET(new Request("http://localhost/api/graph"));
    expect(memoriesSql).toContain("m.status = 'active'");
    expect(memoriesSql).not.toContain("NOT EXISTS");
  });
});
```

- [ ] **Step 5: Run to verify the graph test fails**

Run: `cd web && npx vitest run src/app/api/graph`
Expected: FAIL — no filter in GRAPH_SQL yet.

- [ ] **Step 6: Add the filter to the graph route**

In `web/src/app/api/graph/route.ts`, add the import:

```typescript
import { REDACTED_MARKER } from "@kosha/redact";
```

Delete the `GRAPH_SQL` const. Inside the handler, after `const query = parseGraphQuery(...)`, build the SQL (the filter depends on `query.activeOnly`, so it cannot be a module-level const):

```typescript
    // Redacted originals (superseded by a [redacted] tombstone) never reach the
    // dashboard, even with active=0 (spec §E3). The filter sits OUTSIDE the
    // status OR — `($2 = false OR status AND NOT EXISTS)` would leak, because
    // OR binds looser than AND.
    const redactionFilter = query.activeOnly
      ? ""
      : ` AND NOT EXISTS (SELECT 1 FROM memories s WHERE s.id = m.superseded_by AND s.content = '${REDACTED_MARKER}')`;
    const graphSql = `
      SELECT id, entity_id, category, content, status, superseded_by,
             provenance->>'session_id' AS session_id, provenance->>'machine' AS machine,
             provenance->>'cwd' AS cwd, provenance->>'model' AS model, provenance->>'by' AS by,
             created_at
      FROM (
        SELECT m.*, row_number() OVER (PARTITION BY m.entity_id ORDER BY m.created_at DESC) AS rn
          FROM memories m
         WHERE ($1::uuid[] IS NULL OR m.entity_id = ANY($1::uuid[]))
           AND ($2::boolean = false OR m.status = 'active')${redactionFilter}
      ) ranked
      WHERE rn <= $3
      ORDER BY created_at`;
```

and change `db.query(GRAPH_SQL, [entityIds, query.activeOnly, query.limit])` to `db.query(graphSql, [entityIds, query.activeOnly, query.limit])`.

- [ ] **Step 7: Run both test files to verify they pass**

Run: `cd web && npx vitest run src/lib/curation.test.ts src/app/api/graph`
Expected: PASS (curation 3 tests, graph 2 tests).

- [ ] **Step 8: Commit**

```bash
git add web/src/lib/curation.ts web/src/lib/curation.test.ts web/src/app/api/graph
git commit -m "feat: dashboard never surfaces [redacted] originals (curation + graph)"
```

---

### Task 7: Memories page — admin redact button

**Files:**
- Modify: `web/src/app/memories/page.tsx`
- Modify: `web/src/components/memory-form.tsx`

- [ ] **Step 1: Pass `admin` from the page**

In `web/src/app/memories/page.tsx`, add the import:

```typescript
import { isAdmin } from "@/lib/admin";
```

and change the render call:

```tsx
      <MemoryForm q={q ?? ""} admin={isAdmin(user)} />
```

- [ ] **Step 2: Add the button + handler to `memory-form.tsx`**

In `web/src/components/memory-form.tsx`:

1. Change the signature:

```tsx
export function MemoryForm({ q, admin = false }: { q: string; admin?: boolean }) {
```

2. Add the handler after `save()`:

```tsx
  async function redactMemory(id: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/memories/${id}/redact`, { method: "POST" });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `redact failed: ${response.status}`);
      setResults((rows) => rows.filter((row) => row.id !== id));
      toaster("Memory redacted", {
        description: "Superseded with a [redacted] tombstone — the original stays in the DB until retention expires.",
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
```

3. In the results `<TableHeader>`, after the Content head, add:

```tsx
                {admin ? <TableHead className="pr-4">Actions</TableHead> : null}
```

4. Change the empty-state `colSpan={3}` to `colSpan={admin ? 4 : 3}`.

5. In each results `<TableRow>`, after the content cell, add:

```tsx
                    {admin ? (
                      <TableCell className="pr-4">
                        <Button
                          className="h-7 rounded-md border px-2 text-[11px]"
                          disabled={busy}
                          onClick={() => void redactMemory(hit.id)}
                        >
                          Redact
                        </Button>
                      </TableCell>
                    ) : null}
```

- [ ] **Step 3: Verify the web build + tests still pass**

Run: `cd web && npx vitest run && npm run typecheck`
Expected: PASS, typecheck clean. (No component tests exist in this repo — the page is verified by the drill + build.)

- [ ] **Step 4: Commit**

```bash
git add web/src/app/memories/page.tsx web/src/components/memory-form.tsx
git commit -m "feat: admin redact button on the memories page"
```

---

### Task 8: Drill — export/import roundtrip + redaction legs

**Files:**
- Modify: `scripts/backup-drill.sh`
- Modify: `.github/workflows/backup-drill.yml`

Insert both legs after the PITR leg's schedule re-enable line and before
`echo "== drill: cleanup"`. The stub embeddings server starts once before both
legs — both embed (the redaction route embeds `[redacted]` through the app's
embedder; the import CLI re-embeds every row). The scratch DB is created,
stubbed, migrated and dropped inside the roundtrip leg, so the drill stays
self-contained.

- [ ] **Step 1: Point the CI workflow at the stub**

In `.github/workflows/backup-drill.yml`, replace:

```yaml
      # koshaDeps() constructs an embedder at first request, and createEmbedder
      # requires these. The drill never embeds — the endpoint is never called.
      KOSHA_ENDPOINT: http://drill-embeddings.invalid
```

with:

```yaml
      # koshaDeps() constructs an embedder at first request, and createEmbedder
      # requires these. The E3 legs DO embed (the redaction tombstone through
      # the app's embedder, the import CLI row by row) — the drill starts a stub
      # embeddings server on localhost:8799 inside the app container first.
      KOSHA_ENDPOINT: http://localhost:8799
```

Compose interpolates this into the app container, so the running app AND every
`docker compose exec` CLI (import/migrate) share one endpoint + model.

- [ ] **Step 2: Add the stub + roundtrip leg**

```bash
echo "== drill: stub embeddings endpoint (E3 legs)"
# Both E3 legs embed: the redaction route embeds `[redacted]` through the app's
# embedder, and the import CLI re-embeds every row. Serve zero vectors of the
# configured dim on any path, inside the app container (compose already puts
# KOSHA_ENDPOINT=http://localhost:8799 + KOSHA_EMBEDDING_MODEL on the app).
docker compose exec -d app node --input-type=module -e 'import http from "node:http";const dim=Number(process.env.KOSHA_EMBEDDING_DIM||768);http.createServer((req,res)=>{let b="";req.on("data",c=>b+=c);req.on("end",()=>{res.setHeader("content-type","application/json");res.end(JSON.stringify({data:[{embedding:new Array(dim).fill(0)}]}))})}).listen(8799)'
sleep 1
docker compose exec -T app node --input-type=module -e 'const r = await fetch("http://localhost:8799/embeddings", { method: "POST", body: "{}" }); if (!r.ok) process.exit(1);' || fail "stub embeddings endpoint did not start"
DIM=${KOSHA_EMBEDDING_DIM:-768}
VEC="vector('[' || array_to_string(array_fill(0::real, array[$DIM]), ',') || ']')"

echo "== drill: export/import roundtrip (scratch db)"
# Seed drill-rt: 2 active + 1 superseded chain + 2 [redacted] tombstones
# sharing one content_hash + 2 redacted originals. Re-import must dedupe the
# second tombstone and REMAP the original it superseded onto the survivor.
$PSQL -c "INSERT INTO entities (kind, name) VALUES ('human', 'drill-rt') ON CONFLICT (name) DO NOTHING;"
$PSQL -c "INSERT INTO memories (entity_id, category, content, embedding, provenance, status, content_hash)
  SELECT id, 'fact', 'drill roundtrip fact one', $VEC, '{\"machine\":\"drill\"}'::jsonb, 'active', 'hash-one' FROM entities WHERE name = 'drill-rt';"
$PSQL -c "INSERT INTO memories (entity_id, category, content, embedding, provenance, status, content_hash)
  SELECT id, 'fact', 'drill roundtrip fact two', $VEC, '{\"machine\":\"drill\"}'::jsonb, 'active', 'hash-two' FROM entities WHERE name = 'drill-rt';"
$PSQL -c "INSERT INTO memories (entity_id, category, content, embedding, provenance, status, superseded_by, content_hash)
  SELECT id, 'fact', 'drill roundtrip old', $VEC, '{\"machine\":\"drill\"}'::jsonb, 'superseded',
         (SELECT m.id FROM memories m JOIN entities e ON e.id = m.entity_id WHERE e.name = 'drill-rt' AND m.content = 'drill roundtrip fact one'),
         'hash-three' FROM entities WHERE name = 'drill-rt';"
$PSQL -c "INSERT INTO memories (entity_id, category, content, embedding, provenance, status, content_hash)
  SELECT id, 'fact', '[redacted]', $VEC, '{\"machine\":\"drill\"}'::jsonb, 'active', 'tombhash' FROM entities WHERE name = 'drill-rt';"
$PSQL -c "INSERT INTO memories (entity_id, category, content, embedding, provenance, status, content_hash)
  SELECT id, 'fact', '[redacted]', $VEC, '{\"machine\":\"drill\"}'::jsonb, 'active', 'tombhash' FROM entities WHERE name = 'drill-rt';"
TOMB=$($PSQL -c "SELECT id FROM memories m JOIN entities e ON e.id = m.entity_id WHERE e.name = 'drill-rt' AND m.content = '[redacted]' ORDER BY m.created_at;")
TOMB1=$(head -1 <<<"$TOMB"); TOMB2=$(tail -1 <<<"$TOMB")
$PSQL -c "INSERT INTO memories (entity_id, category, content, embedding, provenance, status, superseded_by, content_hash)
  SELECT id, 'fact', 'drill roundtrip secret one', $VEC, '{\"machine\":\"drill\"}'::jsonb, 'superseded', '$TOMB1', 'hash-secret-one' FROM entities WHERE name = 'drill-rt';"
$PSQL -c "INSERT INTO memories (entity_id, category, content, embedding, provenance, status, superseded_by, content_hash)
  SELECT id, 'fact', 'drill roundtrip secret two', $VEC, '{\"machine\":\"drill\"}'::jsonb, 'superseded', '$TOMB2', 'hash-secret-two' FROM entities WHERE name = 'drill-rt';"
docker compose exec -T app npm run export -- --entity drill-rt --format jsonl --out /tmp/kosha-drill-export.jsonl >/dev/null || fail "export command failed"
ROWS=$(docker compose exec -T app sh -c 'wc -l < /tmp/kosha-drill-export.jsonl' 2>/dev/null | tr -d ' \r') || ROWS=0
[ "$ROWS" = 7 ] || fail "export: expected 7 rows, got $ROWS"
# Scratch DB: createdb makes an EMPTY database — stub Better Auth's "user" table
# first (agent_tokens FKs it), then apply the schema via migrate.
docker compose exec -T db dropdb -U brain --if-exists kosha_drill_rt >/dev/null
docker compose exec -T db createdb -U brain kosha_drill_rt >/dev/null
docker compose exec -T db psql -U brain -d kosha_drill_rt -v ON_ERROR_STOP=1 -c 'CREATE TABLE "user"(id text PRIMARY KEY)' >/dev/null
docker compose exec -T -e KOSHA_DSN="postgres://brain:${DB_PASS}@db:5432/kosha_drill_rt" app npm run migrate >/dev/null || fail "scratch migrate failed"
IMP=$(docker compose exec -T -e KOSHA_DSN="postgres://brain:${DB_PASS}@db:5432/kosha_drill_rt" app npm run import -- --file /tmp/kosha-drill-export.jsonl 2>&1) || true
grep -qF 'imported=7 duplicates=0' <<<"$IMP" || fail "roundtrip import: $IMP"
RT="docker compose exec -T db psql -U brain -d kosha_drill_rt -v ON_ERROR_STOP=1 -tA"
[ "$($RT -c 'SELECT count(*) FROM memories;')" = 7 ] || fail "roundtrip: row count"
[ "$($RT -c 'SELECT count(*) FROM memories m JOIN memories s ON s.id = m.superseded_by;')" = 3 ] || fail "roundtrip: superseded chains not wired"
[ "$($RT -c "SELECT count(DISTINCT superseded_by) FROM memories WHERE content LIKE 'drill roundtrip secret%';")" = 1 ] || fail "roundtrip: deduped tombstone not remapped"
[ "$($RT -c "SELECT provenance->>'machine' FROM memories WHERE content = 'drill roundtrip fact one';")" = "drill" ] || fail "roundtrip: provenance lost"
IMP2=$(docker compose exec -T -e KOSHA_DSN="postgres://brain:${DB_PASS}@db:5432/kosha_drill_rt" app npm run import -- --file /tmp/kosha-drill-export.jsonl 2>&1) || true
grep -qF 'imported=0 duplicates=7' <<<"$IMP2" || fail "roundtrip re-import dedupe: $IMP2"
docker compose exec -T db dropdb -U brain kosha_drill_rt >/dev/null
pass "export/import roundtrip (uuids + chains + provenance + dedupe + tombstone remap)"
```

- [ ] **Step 3: Add the redaction leg**

All checks are scoped to the `drill-redact` entity — the roundtrip leg's
`drill-rt` seed contains `[redacted]` tombstones of its own.

```bash
echo "== drill: redaction (tombstone + active-view erasure)"
$PSQL -c "INSERT INTO entities (kind, name) VALUES ('human', 'drill-redact') ON CONFLICT (name) DO NOTHING;"
$PSQL -c "INSERT INTO memories (entity_id, category, content, embedding, provenance)
  SELECT id, 'fact', 'drill secret token abc123', $VEC, '{\"machine\":\"drill\"}'::jsonb FROM entities WHERE name = 'drill-redact';"
RID=$($PSQL -c "SELECT m.id FROM memories m JOIN entities e ON e.id = m.entity_id WHERE e.name = 'drill-redact' AND m.content = 'drill secret token abc123';")
dash POST "/api/memories/$RID/redact" >/dev/null || fail "redaction route failed"
[ "$($PSQL -c "SELECT count(*) FROM memories m JOIN entities e ON e.id = m.entity_id WHERE e.name = 'drill-redact' AND m.status = 'active' AND m.content LIKE '%abc123%';")" = 0 ] || fail "redaction: original still in the active view"
[ "$($PSQL -c "SELECT count(*) FROM memories m JOIN entities e ON e.id = m.entity_id WHERE e.name = 'drill-redact' AND m.content = '[redacted]' AND m.status = 'active';")" = 1 ] || fail "redaction: tombstone missing"
[ "$($PSQL -c "SELECT status FROM memories WHERE id = '$RID';")" = "superseded" ] || fail "redaction: original not superseded"
GRAPH_JSON=$(dash GET '/api/graph?active=0') || fail "graph API unreachable"
[ "$(grep -c 'abc123' <<<"$GRAPH_JSON" || true)" = 0 ] || fail "redaction: dashboard graph leaks the original"
pass "redaction"
```

- [ ] **Step 4: Run the drill locally (Docker)**

The script seeds the drill user + token itself (`DRILL_TOKEN="kosha-drill-token"`, hashed into `agent_tokens`) — only the sidecar control token and the admin list need exporting. `KOSHA_ADMIN_EMAILS` must reach the app container so the redaction route's `isAdmin` accepts `drill@kosha.local`; `KOSHA_ENDPOINT` + `KOSHA_EMBEDDING_MODEL` must too, so `koshaDeps()` constructs and both E3 legs embed through the stub (compose interpolates host env at `up` time).

```bash
cd /home/arjun/code/pi-packages/kosha-e3-export-import
export KOSHA_BACKUP_API_TOKEN="$(head -c 16 /dev/urandom | base64)"
export KOSHA_ADMIN_EMAILS='drill@kosha.local'
export KOSHA_ENDPOINT='http://localhost:8799'
export KOSHA_EMBEDDING_MODEL='drill-embedding-model'
docker compose up -d --build
bash scripts/backup-drill.sh
docker compose down -v
```

Expected: every leg prints `PASS`, including the two new ones: `PASS: export/import roundtrip (uuids + chains + provenance + dedupe + tombstone remap)` and `PASS: redaction`.

- [ ] **Step 5: Commit**

```bash
git add scripts/backup-drill.sh .github/workflows/backup-drill.yml
git commit -m "test: drill covers export/import roundtrip + redaction tombstone"
```

---

### Task 9: Docs

**Files:**
- Modify: `docs/backup.md`
- Modify: `CONTEXT.md`

- [ ] **Step 1: Add the export/import + redaction section to `docs/backup.md`**

Append after the §Dashboard (E2) section:

```markdown
## Export/import + redaction (Phase 9 / E3)

Per-entity export and import keep the append-only guarantee across stores:

- `npm run export -- --entity <name> [--format jsonl|markdown] [--out <file>]`
  dumps every row of one entity (active + superseded, chains intact) as JSONL
  (importable) or markdown (human-readable, never parsed back). An export
  re-emits redacted originals verbatim — export files contain the original
  content until retention expires.
- `npm run import -- --file <export.jsonl>` inserts rows with their ORIGINAL
  UUIDs (re-keying would break `superseded_by` chains), preserving provenance,
  status and created_at; every row is re-embedded, so `KOSHA_ENDPOINT` +
  `KOSHA_EMBEDDING_MODEL` must be reachable. Import never updates an existing
  row: a row whose UUID already exists, or whose `(entity, content_hash)`
  matches an ACTIVE row, is skipped as a duplicate — a superseded memory with
  identical text never blocks a new active one. Import does not re-judge
  (documented exception — restored rows carry their original provenance).
  Chains are wired after insert inside one transaction; a file referencing an
  unknown `superseded_by` fails the whole import.
- Redaction (admin-only, `POST /api/memories/<id>/redact`): supersedes the
  memory with a `[redacted]` tombstone. Recall and the dashboard (curation
  chains, graph) never surface the original again — but the original row and
  its content stay in the DB and in backups until retention expires. This is
  the honest limitation: byte-level erasure would require breaking
  append-only, which is rejected. The audit trail (provenance) survives.
  Redaction needs `KOSHA_ADMIN_EMAILS` to be set — an empty admin list makes
  every signed-in user an admin. It supersedes only the targeted row: an
  earlier version of the same memory (A superseded by B, then B redacted)
  still appears in curation chains and the graph, and cannot be redacted
  afterwards (redaction requires an active row).
- CI: the drill (`.github/workflows/backup-drill.yml`) covers the
  export/import roundtrip (uuids + chains + provenance + dedupe) and the
  redaction tombstone on a GitHub-hosted runner.
```

- [ ] **Step 2: Add the E3 bullet to `CONTEXT.md`**

After the E2 bullet, add:

```markdown
- Phase 9 / E3 (ZOS-389): export/import + redaction — `npm run export` /
  `npm run import` (scripts/export.ts, scripts/import.ts; lib src/export-import.ts),
  admin redaction `POST /api/memories/<id>/redact` (src/redact.ts, tombstone
  `[redacted]`), curation + graph filter redacted rows, drill legs for
  roundtrip + redaction. Import keeps UUIDs, never updates, re-embeds, no
  re-judge. Branch phase-9-export-import-e3.
```

- [ ] **Step 3: Commit**

```bash
git add docs/backup.md CONTEXT.md
git commit -m "docs: export/import + redaction (Phase 9 / E3)"
```

---

### Task 10: Full green + push/PR/merge

- [ ] **Step 1: Run the full suite**

Run: `npm test && npm run typecheck && cd web && npx vitest run && npm run typecheck`
Expected: everything passes.

- [ ] **Step 2: Tick the plan checkboxes and commit**

Change every `- [ ]` to `- [x]` in this plan file, then:

```bash
git add docs/superpowers/plans/2026-12-20-kosha-growth-roadmap-phase-9-export-import-e3.md
git commit -m "docs: tick E3 plan checkboxes"
```

- [ ] **Step 3: Push and open the PR**

```bash
git push -u origin phase-9-export-import-e3
gh pr create --repo zosmaai/kosha --title "Phase 9 / E3: export/import + redaction" --body "$(cat <<'EOF'
## What

- `npm run export` / `npm run import` — per-entity JSONL/markdown export, UUID-preserving import with active-hash dedupe (no updates, re-embed, provenance kept, chains wired in one transaction).
- Admin redaction `POST /api/memories/[id]/redact` — `[redacted]` tombstone; curation + graph never surface redacted originals; recall already active-only.
- Drill legs: export/import roundtrip (scratch DB + stub embeddings) and redaction tombstone.

Closes ZOS-389.

## Test

- Unit: export-import lib + CLIs, redact lib, redact route, curation/graph filters.
- Drill: `PASS export/import roundtrip …`, `PASS redaction` (local + CI workflow).

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
```

- [ ] **Step 4: Code-review the diff before merge**

Run: `plannotator review --base main` (or review the PR diff manually). Fix anything real; re-run tests if code changes.

- [ ] **Step 5: Merge and close the ticket**

```bash
gh pr merge --squash --delete-branch
git checkout main && git pull
```

Update the Plane ticket ZOS-389 to Done (same MCP flow as E2 — `mcp__local-mcp` Plane tools; the API is `PATCH /api/v1/.../issues/ZOS-389/`).

---

## Manual verification (after merge)

- [ ] `npm run export -- --entity <name>` prints JSONL; `--format markdown` prints readable markdown; `--out` writes the file.
- [ ] Import a JSONL export into a scratch DB: rows land with original UUIDs; re-import reports `imported=0 duplicates=N`.
- [ ] Redact a memory as admin: recall no longer returns it; `/memories` and `/graph` never show the original; the row is `superseded` in the DB.
- [ ] Non-admin redact attempt returns 403.
- [ ] The CI drill workflow is green on the merge commit.

## Out of scope (do not build)

- Byte-level erasure / breaking append-only.
- Re-judging on import; cross-entity import; markdown import.
- New memory statuses; DB-level unique constraint on `(entity_id, content_hash)`.
- Graph canvas UI changes; PITR leg changes (E2 already covers them).