import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";
import { parseGraphQuery, perEntityCap } from "@/lib/graph-query";
import { viewerScope } from "@/lib/access";
import { visibilityClause } from "@kosha/access";
import { REDACTED_MARKER } from "@kosha/redact";

export async function GET(request: Request) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  try {
    const query = parseGraphQuery(new URL(request.url).searchParams);
    const { db } = koshaDeps();
    const scope = await viewerScope(db, user);
    const entVis = visibilityClause(scope, "e", 2);
    const memVis = visibilityClause(scope, "e", 4);
    // Redacted originals (superseded by a [redacted] tombstone) never reach the
    // dashboard, even with active=0 (spec §E3). The filter sits OUTSIDE the
    // status OR — `($2 = false OR status AND NOT EXISTS)` would leak, because
    // OR binds looser than AND. Its placeholder shifts right when the
    // visibility params occupy $4/$5 — pg rejects param-count mismatch.
    const redactionSlot = 4 + memVis.params.length;
    const redactionFilter = query.activeOnly
      ? ""
      : ` AND NOT EXISTS (SELECT 1 FROM memories s WHERE s.id = m.superseded_by AND s.content = $${redactionSlot})`;
    const graphSql = `
      SELECT id, entity_id, category, content, status, superseded_by,
             provenance->>'session_id' AS session_id, provenance->>'machine' AS machine,
             provenance->>'cwd' AS cwd, provenance->>'model' AS model, provenance->>'by' AS by,
             created_at
      FROM (
        SELECT m.*, row_number() OVER (PARTITION BY m.entity_id ORDER BY m.created_at DESC) AS rn
          FROM memories m JOIN entities e ON e.id = m.entity_id
         WHERE ($1::uuid[] IS NULL OR m.entity_id = ANY($1::uuid[]))
           AND ($2::boolean = false OR m.status = 'active')${redactionFilter}${memVis.sql ? ` AND ${memVis.sql}` : ""}
      ) ranked
      WHERE rn <= $3
      ORDER BY created_at`;
    const entities = await db.query(
      `SELECT e.id, e.kind, e.name FROM entities e
        WHERE ($1::uuid[] IS NULL OR e.id = ANY($1::uuid[]))${entVis.sql ? ` AND ${entVis.sql}` : ""}
        ORDER BY e.name`,
      [query.entities, ...entVis.params],
    );
    const memories = await db.query(graphSql, [
      query.entities,
      query.activeOnly,
      perEntityCap(query.limit, entities.length),
      ...memVis.params,
      // The redaction param exists only with the redaction filter.
      ...(query.activeOnly ? [] : [REDACTED_MARKER]),
    ]);
    // derives-from edges target packets, not memory nodes; the canvas shows related only
    const edges = await db.query<{ from_id: string; to_memory_id: string }>(
      "SELECT from_id, to_memory_id FROM memory_edges WHERE kind = 'related'",
    );
    return json({ entities, memories, edges, generated_at: new Date().toISOString() });
  } catch (error) {
    return errorResponse(error);
  }
}
