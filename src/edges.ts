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
         VALUES ($1, $2, $3)
         ON CONFLICT (from_id, to_packet_id) WHERE kind = 'derives-from' DO NOTHING`,
        [id, packetId, "derives-from"],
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
      // related is undirected: canonical order means one row per unordered pair,
      // so a reversed sighting later cannot double-emit (B2 traverses one way).
      const [fromId, toId] = vecs[i].id < vecs[j].id ? [vecs[i].id, vecs[j].id] : [vecs[j].id, vecs[i].id];
      await db.query(
        `INSERT INTO memory_edges (from_id, to_memory_id, kind)
         VALUES ($1, $2, $3)
         ON CONFLICT (from_id, to_memory_id) WHERE kind = 'related' DO NOTHING`,
        [fromId, toId, "related"],
      );
    }
  }
}
