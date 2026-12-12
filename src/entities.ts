import type { Db } from "./db.js";

export type EntityKind = "human" | "agent";

export function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Property: one entity per normalized name, created on first use.
 * `ON CONFLICT DO UPDATE` (not `DO NOTHING`) so RETURNING always yields a row.
 */
export async function resolveEntity(
  db: Db,
  name: string,
  agentNames: string[],
  kindOverride?: EntityKind,
): Promise<string> {
  const normalized = normalizeName(name);
  if (!normalized) throw new Error("entity name is empty");

  const knownAgents = agentNames.map(normalizeName);
  const kind: EntityKind = kindOverride ?? (knownAgents.includes(normalized) ? "agent" : "human");

  const rows = await db.query<{ id: string }>(
    `INSERT INTO entities (kind, name) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [kind, normalized],
  );
  return rows[0].id;
}
