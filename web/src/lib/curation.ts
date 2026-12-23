import type pg from "pg";
import { visibilityClause, type ViewerScope } from "@kosha/access";
import { REDACTED_MARKER } from "@kosha/redact";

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
 * counts. Captured turns are queued async (ZOS-397, capture_queue), so there
 * is no synchronous "pending" state to show here.
 */
export async function curationStats(pool: Pick<pg.Pool, "query">, scope?: ViewerScope) {
  const vis = visibilityClause(scope, "em", 2);
  const [chains, orphans, sources] = await Promise.all([
    pool.query<SupersededRow>(
      `SELECT m.id, m.content, m.superseded_by, s.status AS successor_status
         FROM memories m
         JOIN entities em ON em.id = m.entity_id
         LEFT JOIN memories s ON s.id = m.superseded_by
        WHERE m.status = 'superseded'
          AND (s.content IS NULL OR s.content <> $1)${vis.sql ? ` AND ${vis.sql}` : ""}
        ORDER BY m.created_at DESC`,
      [REDACTED_MARKER, ...vis.params],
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