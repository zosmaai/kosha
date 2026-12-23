import type { Db } from "./db";
import { visibilityClause, type ViewerScope } from "./access";
import { normalizeName } from "./entities";
import type { Category } from "./types";

const CAP = 200;

export interface ProfileEntry {
  id: string;
  category: Category;
  content: string;
  created_at: string;
  provenance: Record<string, unknown>;
}

export interface ProfileResult {
  entity: string;
  entries: ProfileEntry[];
  truncated: boolean;
}

export async function profile(
  deps: { db: Db },
  input: { entity: string; category?: Category; scope?: ViewerScope },
): Promise<ProfileResult> {
  const entity = normalizeName(input.entity);
  const params: unknown[] = [entity, CAP + 1];
  let categoryFilter = "";
  if (input.category) {
    params.push(input.category);
    categoryFilter = ` AND m.category = $3`;
  }
  const vis = visibilityClause(input.scope, "e", params.length + 1);
  const visibilityFilter = vis.sql ? ` AND ${vis.sql}` : "";
  params.push(...vis.params);

  const rows = await deps.db.query<ProfileEntry>(
    `SELECT m.id, m.category, m.content, m.created_at::text AS created_at, m.provenance
     FROM memories m JOIN entities e ON e.id = m.entity_id
     WHERE e.name = $1 AND m.status = 'active'${categoryFilter}${visibilityFilter}
     ORDER BY m.category, m.created_at DESC
     LIMIT $2`,
    params,
  );

  return { entity, entries: rows.slice(0, CAP), truncated: rows.length > CAP };
}
