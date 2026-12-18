import type pg from "pg";
import { normalizeName, type EntityKind } from "@kosha/entities";

type Pool = Pick<pg.Pool, "query">;

const SELECT = `SELECT e.name, e.kind, e.bio,
  (SELECT count(*) FROM memories m WHERE m.entity_id = e.id AND m.status = 'active')::int AS memory_count
  FROM entities e`;

/** Escape LIKE metacharacters so q=% doesn't match every row. */
function likePattern(q: string): string {
  return `%${q.replace(/[%_]/g, (c) => `\\${c}`)}%`;
}

export async function listEntities(pool: Pool, q = "") {
  if (q) {
    const { rows } = await pool.query(
      `${SELECT} WHERE e.name ILIKE $1 OR e.bio ILIKE $1 ORDER BY e.name`,
      [likePattern(q)],
    );
    return rows;
  }
  const { rows } = await pool.query(`${SELECT} ORDER BY e.name`);
  return rows;
}

/** Same inference resolveEntity uses: a configured agent name is an agent, everyone else a human. */
export function entityKind(entity: string, agentNames: string[]): EntityKind {
  const normalized = normalizeName(entity);
  return agentNames.map(normalizeName).includes(normalized) ? "agent" : "human";
}

/** Upsert: a first-time introducer without an entities row still gets one. */
export async function setBio(pool: Pool, entity: string, bio: string, kind: EntityKind = "human") {
  await pool.query(
    `INSERT INTO entities (kind, name, bio) VALUES ($3, $1, $2)
     ON CONFLICT (name) DO UPDATE SET bio = EXCLUDED.bio`,
    [entity, bio, kind],
  );
}