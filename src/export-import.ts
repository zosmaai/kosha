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
}

function parseRow(line: string, index: number): ParsedRow {
  // explicit annotation: TS never-call CFA needs the variable typed, not just
  // the arrow's return type, or the typeof checks below never narrow.
  const fail: (why: string) => never = (why) => {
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
  const supersededBy = (row.superseded_by as string | null) ?? null;
  if (
    supersededBy !== null &&
    (typeof row.superseded_by !== "string" || !UUID.test(supersededBy))
  ) {
    fail("superseded_by must be a uuid or null");
  }
  // Internal consistency: the two fields must agree on the row's status.
  if (row.status === "active" && supersededBy !== null) fail("active rows cannot have superseded_by");
  if (row.status === "superseded" && supersededBy === null) fail("superseded rows must set superseded_by");
  if (!row.provenance || typeof row.provenance !== "object" || Array.isArray(row.provenance)) {
    fail("provenance must be an object");
  }
  if (typeof row.created_at !== "string") fail("created_at must be an ISO string");
  return {
    id: row.id,
    entity: normalizeName(row.entity),
    category: row.category as Category,
    content: row.content,
    status: row.status,
    superseded_by: supersededBy,
    provenance: row.provenance as Record<string, unknown>,
    created_at: row.created_at,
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
      // Always recompute: the file's content_hash is untrusted, and dedupe is
      // only consistent if every row's key is sha256(content).
      const hash = createHash("sha256").update(row.content).digest("hex");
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