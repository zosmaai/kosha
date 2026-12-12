import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";

const GRAPH_SQL = `
  SELECT id, entity_id, category, content, status, superseded_by,
         provenance->>'session_id' AS session_id, provenance->>'machine' AS machine,
         provenance->>'cwd' AS cwd, provenance->>'model' AS model, provenance->>'by' AS by,
         created_at
  FROM memories ORDER BY created_at`;

export async function GET() {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const { db } = koshaDeps();
    const [entities, memories] = await Promise.all([
      db.query("SELECT id, kind, name FROM entities ORDER BY name"),
      db.query(GRAPH_SQL),
    ]);
    return json({ entities, memories, generated_at: new Date().toISOString() });
  } catch (error) {
    return errorResponse(error);
  }
}