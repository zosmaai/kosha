import type { Db } from "./db";
import { DEFAULT_SCHEDULE, type SourceSchedule } from "./schedule";

/** Config-validation error for source rows (bad adapter config shape). */
export class SourceConfigError extends Error {}

export interface SourceRow {
  id: string;
  adapter: string;
  entity: string;
  config: Record<string, unknown>;
  secret: string | null;
  enabled: boolean;
  schedule: SourceSchedule;
  cursor: Record<string, unknown>;
  last_run_at: string | null;
  last_error: string | null;
}

const COLUMNS = "id, adapter, entity, config, secret, enabled, schedule, cursor, last_run_at, last_error";

export async function listSources(db: Db, enabledOnly = false): Promise<SourceRow[]> {
  const rows = await db.query<SourceRow>(
    `SELECT ${COLUMNS} FROM sources ${enabledOnly ? "WHERE enabled" : ""} ORDER BY adapter, entity`,
  );
  return rows.map((row) => ({
    ...row,
    schedule: (row.schedule as SourceSchedule | undefined) ?? DEFAULT_SCHEDULE,
    config: row.config ?? {},
    cursor: row.cursor ?? {},
  }));
}

export async function insertSource(
  db: Db,
  input: { adapter: string; entity: string; config: Record<string, unknown>; secret?: string; enabled?: boolean; schedule?: SourceSchedule },
): Promise<SourceRow> {
  const rows = await db.query<SourceRow>(
    `INSERT INTO sources (adapter, entity, config, secret, enabled, schedule)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6::jsonb)
     RETURNING ${COLUMNS}`,
    [
      input.adapter,
      input.entity,
      JSON.stringify(input.config),
      input.secret ?? null,
      input.enabled ?? false,
      JSON.stringify(input.schedule ?? DEFAULT_SCHEDULE),
    ],
  );
  return rows[0];
}

export async function updateSource(
  db: Db,
  id: string,
  patch: { config?: Record<string, unknown>; secret?: string | null; enabled?: boolean; schedule?: SourceSchedule },
): Promise<SourceRow | null> {
  const sets: string[] = ["updated_at = now()"];
  const params: unknown[] = [];
  if (patch.config !== undefined) {
    params.push(JSON.stringify(patch.config));
    sets.push(`config = $${params.length}::jsonb`);
  }
  if (patch.schedule !== undefined) {
    params.push(JSON.stringify(patch.schedule));
    sets.push(`schedule = $${params.length}::jsonb`);
  }
  if (patch.secret !== undefined) {
    params.push(patch.secret);
    sets.push(`secret = $${params.length}`);
  }
  if (patch.enabled !== undefined) {
    params.push(patch.enabled);
    sets.push(`enabled = $${params.length}`);
  }
  params.push(id);
  const rows = await db.query<SourceRow>(
    `UPDATE sources SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING ${COLUMNS}`,
    params,
  );
  return rows[0] ?? null;
}

/** Post-run bookkeeping. The cursor advances only when `cursor` is provided
 *  (a clean pass); `error` records the failure (null clears it). Every attempt
 *  stamps last_run_at. */
export async function setSourceRunState(
  db: Db,
  id: string,
  state: { cursor?: Record<string, unknown>; error?: string | null },
): Promise<void> {
  const params: unknown[] = [];
  const sets: string[] = [];
  if (state.cursor !== undefined) {
    params.push(JSON.stringify(state.cursor));
    sets.push(`cursor = $${params.length}::jsonb`);
  }
  params.push(state.error ?? null);
  sets.push(`last_error = $${params.length}`);
  params.push(id);
  await db.query(`UPDATE sources SET ${sets.join(", ")}, last_run_at = now() WHERE id = $${params.length}`, params);
}

export async function findSourceByPrefix(db: Db, prefix: string): Promise<SourceRow[]> {
  // Escape LIKE wildcards so `enable %` cannot match every row; ids are
  // lowercase uuids, so match case-insensitively.
  const escaped = prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
  return db.query<SourceRow>(
    `SELECT ${COLUMNS} FROM sources WHERE lower(id::text) LIKE lower($1) ESCAPE '\\' ORDER BY created_at`,
    [`${escaped}%`],
  );
}

export async function getSource(db: Db, id: string): Promise<SourceRow | null> {
  const rows = await db.query<SourceRow>(`SELECT ${COLUMNS} FROM sources WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function entityExists(db: Db, entity: string): Promise<boolean> {
  const rows = await db.query("SELECT 1 FROM entities WHERE name = $1", [entity]);
  return rows.length > 0;
}