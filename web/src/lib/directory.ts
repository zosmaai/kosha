import type pg from "pg";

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

/** Upsert: a first-time introducer without an entities row still gets one. */
export async function setBio(pool: Pool, entity: string, bio: string) {
  await pool.query(
    `INSERT INTO entities (kind, name, bio) VALUES ('human', $1, $2)
     ON CONFLICT (name) DO UPDATE SET bio = EXCLUDED.bio`,
    [entity, bio],
  );
}