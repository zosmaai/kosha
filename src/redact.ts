import { createHash } from "node:crypto";
import { vectorLiteral, type Db } from "./db";
import type { Embedder } from "./embed";
import type { Category } from "./types";

/** The tombstone marker: a redacted memory is superseded by a row whose
 *  content is exactly this (spec §E3 — active-view erasure). */
export const REDACTED_MARKER = "[redacted]";

/** The target memory is not active (missing or already superseded). Callers
 *  dispatch on instanceof, never on the message text. */
export class MemoryNotActiveError extends Error {
  constructor(message = "memory not found or already superseded") {
    super(message);
    this.name = "MemoryNotActiveError";
  }
}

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
  if (rows.length === 0) throw new MemoryNotActiveError();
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
    // Check the UPDATE result: a concurrent supersede can commit between the
    // SELECT above and this transaction — then no row is superseded, and the
    // throw rolls the tombstone insert back (no orphan active [redacted]).
    const updated = await tx.query<{ id: string }>(
      `UPDATE memories SET status = 'superseded', superseded_by = $1, updated_at = now()
        WHERE id = $2 AND status = 'active' RETURNING id`,
      [tombstoneId, memoryId],
    );
    if (updated.length === 0) throw new MemoryNotActiveError();
    return { tombstoneId };
  });
}