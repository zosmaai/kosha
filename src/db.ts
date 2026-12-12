import pg from "pg";

/** Minimal database surface so units can be tested with a fake. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** pgvector accepts the text form `[1,2,3]`, cast with `::vector`. */
export function vectorLiteral(vector: number[]): string {
  if (vector.some((n) => !Number.isFinite(n))) {
    throw new Error("embedding contains a non-finite value");
  }
  return `[${vector.join(",")}]`;
}

export function createDb(dsn: string): Db {
  const pool = new pg.Pool({ connectionString: dsn, max: 4 });

  const wrap = (
    run: (sql: string, params?: unknown[]) => Promise<pg.QueryResult>,
    close: () => Promise<void>,
  ): Db => ({
    async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
      const result = await run(sql, params);
      return result.rows as T[];
    },
    async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const tx = wrap((sql, params) => client.query(sql, params), async () => {});
        const out = await fn(tx);
        await client.query("COMMIT");
        return out;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    close,
  });

  return wrap((sql, params) => pool.query(sql, params), () => pool.end());
}
