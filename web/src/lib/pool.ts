import pg from "pg";

let pool: pg.Pool | undefined;

/** One pool per process; KOSHA_DSN is the same DSN the core modules use. */
export function getPool(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: process.env.KOSHA_DSN, max: 4 });
  return pool;
}