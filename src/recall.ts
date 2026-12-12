import { vectorLiteral, type Db } from "./db.js";
import type { Embedder } from "./embed.js";
import { normalizeName } from "./entities.js";
import { reciprocalRankFusion } from "./rrf.js";
import type { Category, MemoryHit } from "./types.js";

// created_at::text: node-postgres returns timestamptz as Date; the tools slice it as a string.
const SELECT_COLUMNS = `m.id, m.content, m.category, e.name AS entity, m.created_at::text AS created_at, m.provenance`;

export interface RecallDeps {
  db: Db;
  embed: Embedder;
}

export interface RecallInput {
  query: string;
  entity?: string;
  category?: Category;
  limit?: number;
}

/** Filters shared by both searches. `startIndex` is the first free $n. */
function filterClause(startIndex: number, entity?: string, category?: Category) {
  const parts = ["m.status = 'active'"];
  const params: unknown[] = [];
  let index = startIndex;
  if (entity) {
    params.push(normalizeName(entity));
    parts.push(`m.entity_id = (SELECT id FROM entities WHERE name = $${index++})`);
  }
  if (category) {
    params.push(category);
    parts.push(`m.category = $${index++}`);
  }
  return { sql: parts.join(" AND "), params };
}

/**
 * Hybrid recall. Filters live inside both searches so a scoped query is not
 * starved by globally-ranked results. A failed embedding degrades to FTS.
 */
export async function recall(deps: RecallDeps, input: RecallInput): Promise<MemoryHit[]> {
  const limit = input.limit ?? 10;
  const filters = filterClause(2, input.entity, input.category);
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

  return reciprocalRankFusion(lists)
    .slice(0, limit)
    .map((ranked) => byId.get(ranked.id))
    .filter((row): row is MemoryHit => row !== undefined);
}
