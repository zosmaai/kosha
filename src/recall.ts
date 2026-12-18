import { vectorLiteral, type Db } from "./db";
import type { Embedder } from "./embed";
import { normalizeName, type EntityKind } from "./entities";
import type { Reranker } from "./reranker";
import { reciprocalRankFusion } from "./rrf";
import type { Category, MemoryHit } from "./types";

// created_at::text: node-postgres returns timestamptz as Date; the tools slice it as a string.
const SELECT_COLUMNS = `m.id, m.content, m.category, e.name AS entity, m.created_at::text AS created_at, m.provenance`;

/** Hits beyond the pool are appended after the reranked ones, in RRF order. */
export const RERANK_POOL = 20;

export interface RecallDeps {
  db: Db;
  embed: Embedder;
  rerank?: Reranker;
}

export interface RecallInput {
  query: string;
  entity?: string;
  category?: Category;
  kind?: EntityKind;
  /** Inclusive ISO date: only memories created at/after this. */
  since?: string;
  limit?: number;
  rerank?: boolean;
}

/** Filters shared by both searches. `startIndex` is the first free $n. */
function filterClause(startIndex: number, input: Pick<RecallInput, "entity" | "category" | "kind" | "since">) {
  const parts = ["m.status = 'active'"];
  const params: unknown[] = [];
  let index = startIndex;
  if (input.entity) {
    params.push(normalizeName(input.entity));
    parts.push(`m.entity_id = (SELECT id FROM entities WHERE name = $${index++})`);
  }
  if (input.category) {
    params.push(input.category);
    parts.push(`m.category = $${index++}`);
  }
  if (input.kind) {
    params.push(input.kind);
    parts.push(`m.entity_id IN (SELECT id FROM entities WHERE kind = $${index++})`);
  }
  if (input.since) {
    params.push(input.since);
    parts.push(`m.created_at >= $${index++}`);
  }
  return { sql: parts.join(" AND "), params };
}

/**
 * Hybrid recall. Filters live inside both searches so a scoped query is not
 * starved by globally-ranked results. A failed embedding degrades to FTS.
 * fuse → map → rerank → slice: reranking reorders the top-20 pool only;
 * it never filters, and any failure keeps the RRF order.
 */
export async function recall(deps: RecallDeps, input: RecallInput): Promise<MemoryHit[]> {
  const limit = input.limit ?? 10;
  const filters = filterClause(2, input);
  const lists: MemoryHit[][] = [];

  try {
    const vector = vectorLiteral(await deps.embed(input.query));
    lists.push(
      await deps.db.query<MemoryHit>(
        `SELECT ${SELECT_COLUMNS}
         FROM memories m JOIN entities e ON e.id = m.entity_id
         WHERE ${filters.sql}
         ORDER BY m.embedding <=> $1::vector
         LIMIT 50`,
        [vector, ...filters.params],
      ),
    );
  } catch {
    // FTS-only fallback: recall must still work without the embedding endpoint.
  }

  lists.push(
    await deps.db.query<MemoryHit>(
      `SELECT ${SELECT_COLUMNS}
       FROM memories m JOIN entities e ON e.id = m.entity_id
       WHERE ${filters.sql} AND m.tsv @@ websearch_to_tsquery('english', $1)
       ORDER BY ts_rank(m.tsv, websearch_to_tsquery('english', $1)) DESC
       LIMIT 50`,
      [input.query, ...filters.params],
    ),
  );

  const byId = new Map<string, MemoryHit>();
  for (const list of lists) for (const row of list) byId.set(row.id, row);

  const hits = reciprocalRankFusion(lists)
    .map((ranked) => byId.get(ranked.id))
    .filter((row): row is MemoryHit => row !== undefined);

  if (deps.rerank === undefined || input.rerank === false || hits.length === 0) return hits.slice(0, limit);

  const pool = hits.slice(0, RERANK_POOL);
  const overflow = hits.slice(RERANK_POOL);
  try {
    const scored = await deps.rerank({
      query: input.query,
      hits: pool.map((hit) => ({ id: hit.id, text: hit.content })),
    });
    const order = new Map(
      [...scored]
        .sort((a, b) => b.score - a.score) // ties keep input (RRF) order: sort is stable
        .map((entry, index) => [entry.id, index]),
    );
    const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
    const kept = [...pool].sort((a, b) => rank(a.id) - rank(b.id));
    return [...kept, ...overflow].slice(0, limit);
  } catch {
    return hits.slice(0, limit);
  }
}
