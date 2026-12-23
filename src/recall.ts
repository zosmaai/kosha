import { vectorLiteral, type Db } from "./db";
import { visibilityClause, type ViewerScope } from "./access";
import type { Embedder } from "./embed";
import { normalizeName, type EntityKind } from "./entities";
import type { Reranker } from "./reranker";
import { reciprocalRankFusion } from "./rrf";
import type { Category, MemoryHit } from "./types";

// created_at::text: node-postgres returns timestamptz as Date; the tools slice it as a string.
const SELECT_COLUMNS = `m.id, m.content, m.category, e.name AS entity, m.created_at::text AS created_at, m.provenance`;

/** Hits beyond the pool are appended after the reranked ones, in RRF order. */
export const RERANK_POOL = 20;

/** Link traversal (spec §B2): the top fused hits seed related-edge expansion;
 *  neighbors rejoin the fusion as a third list so they compete on rank. */
export const LINK_SEEDS = 5;

/** Supersession chains resolve within this many hops (cycle + runaway guard). */
const CHAIN_MAX_HOPS = 10;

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
     WHERE kind = 'related' AND (from_id = ANY($1::uuid[]) OR to_memory_id = ANY($1::uuid[]))
     ORDER BY from_id, to_memory_id`,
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

export interface RecallDeps {
  db: Db;
  embed: Embedder;
  rerank?: Reranker;
  /** Rerank-score floor (rubric 0-4). Pool hits below it are dropped; unset = no filtering. */
  minScore?: number;
  /** Per-signal RRF weights [vector, fts]. Unset = equal (today's behavior). */
  weights?: [number, number];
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
  /** Viewer scope for access control; absent or gated=false = ungated. */
  scope?: ViewerScope;
}

/** Filters shared by both searches. `startIndex` is the first free $n. */
function filterClause(
  startIndex: number,
  input: Pick<RecallInput, "entity" | "category" | "kind" | "since" | "scope">,
  activeOnly = true,
) {
  const parts = activeOnly ? ["m.status = 'active'"] : [];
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
  const vis = visibilityClause(input.scope, "e", index);
  if (vis.sql) {
    parts.push(vis.sql);
    params.push(...vis.params);
  }
  return { sql: parts.join(" AND "), params };
}

/**
 * Hybrid recall. Filters live inside both searches so a scoped query is not
 * starved by globally-ranked results. A failed embedding degrades to FTS.
 * fuse → map → rerank → threshold → slice: reranking reorders the top-20 pool
 * and drops pool hits scoring below `minScore`; overflow beyond the pool keeps
 * RRF order unscored (never thresholded); any rerank failure keeps the RRF
 * order unthresholded.
 */
export async function recall(deps: RecallDeps, input: RecallInput): Promise<MemoryHit[]> {
  const limit = input.limit ?? 10;
  const filters = filterClause(2, input);
  const lists: MemoryHit[][] = [];
  const listWeights: number[] = [];
  const weights = deps.weights ?? [1, 1];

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
    listWeights.push(weights[0]);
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
  listWeights.push(weights[1]);

  const byId = new Map<string, MemoryHit>();
  for (const list of lists) for (const row of list) byId.set(row.id, row);

  // Link traversal (spec §B2): neighbors of the top fused hits rejoin the fusion
  // as a third list. Additive and best-effort — a failure keeps the fused results.
  const seeds = reciprocalRankFusion(lists, 60, listWeights).slice(0, LINK_SEEDS).map((ranked) => ranked.id);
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

  const hits = reciprocalRankFusion(lists, 60, listWeights)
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
    let kept = [...pool].sort((a, b) => rank(a.id) - rank(b.id));
    const minScore = deps.minScore;
    if (minScore !== undefined) {
      const score = new Map(scored.map((entry) => [entry.id, entry.score]));
      kept = kept.filter((hit) => (score.get(hit.id) ?? 0) >= minScore);
    }
    return [...kept, ...overflow].slice(0, limit);
  } catch {
    return hits.slice(0, limit);
  }
}