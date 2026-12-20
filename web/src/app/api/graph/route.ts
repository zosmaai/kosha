import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";
import { parseGraphQuery, perEntityCap } from "@/lib/graph-query";
import { REDACTED_MARKER } from "@kosha/redact";

export async function GET(request: Request) {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const query = parseGraphQuery(new URL(request.url).searchParams);
    const { db } = koshaDeps();
    // Redacted originals (superseded by a [redacted] tombstone) never reach the
    // dashboard, even with active=0 (spec §E3). The filter sits OUTSIDE the
    // status OR — `($2 = false OR status AND NOT EXISTS)` would leak, because
    // OR binds looser than AND.
    const redactionFilter = query.activeOnly
      ? ""
      : ` AND NOT EXISTS (SELECT 1 FROM memories s WHERE s.id = m.superseded_by AND s.content = $4)`;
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
    const entities = await db.query(
      "SELECT id, kind, name FROM entities WHERE $1::uuid[] IS NULL OR id = ANY($1::uuid[]) ORDER BY name",
      [query.entities],
    );
    const memories = await db.query(graphSql, [
      query.entities,
      query.activeOnly,
      perEntityCap(query.limit, entities.length),
      // $4 exists only with the redaction filter — pg rejects param-count mismatch.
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
