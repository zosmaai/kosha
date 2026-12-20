/** Backup config rows (Phase 9 / E2): schedule + retention live in the shared
 *  `settings` table (key/value jsonb — the same table D2's knobs use), so no
 *  migration is needed. Rows are optional: missing = scheduling off / env
 *  default. A stale or invalid row is dropped, never fatal — backup cadence
 *  must not fail on a settings row (same rule as src/settings.ts). */
import { parseCron } from "../schedule";
import type { Db } from "../db";

export const BACKUP_SETTING_ROWS = {
  schedule: "backup.schedule",
  retention: "backup.retention",
} as const;
export type BackupSettingKey = keyof typeof BACKUP_SETTING_ROWS;

export interface BackupConfig {
  /** 5-field cron expression; absent = scheduled backups off. */
  schedule?: string;
  /** wal-g retain count after each successful push; absent = env default. */
  retention?: number;
}

const ROW_TO_KEY: Map<string, BackupSettingKey> = new Map(
  Object.entries(BACKUP_SETTING_ROWS).map(([key, row]) => [row, key as BackupSettingKey]),
);

/** Validate + normalize a raw schedule value: a 5-field cron string, or
 *  null/undefined to delete the row. Throws Error with a caller-safe message. */
export function parseBackupSchedule(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string" || parseCron(raw) === null) {
    throw new Error("schedule must be a 5-field cron expression (minute hour dom month dow) or null to disable");
  }
  return raw.trim().replace(/\s+/g, " ");
}

/** Validate + normalize a raw retention value: integer 1..3650, or
 *  null/undefined to delete the row. Throws Error with a caller-safe message. */
export function parseBackupRetention(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > 3650) {
    throw new Error("retention must be an integer between 1 and 3650, or null to use the env default");
  }
  return raw;
}

/** Read both rows. An invalid/stale row is dropped (env default / off stands). */
export async function getBackupConfig(db: Db): Promise<BackupConfig> {
  const rows = await db.query<{ key: string; value: unknown }>(
    "SELECT key, value FROM settings WHERE key = ANY($1::text[])",
    [Object.values(BACKUP_SETTING_ROWS)],
  );
  const out: BackupConfig = {};
  for (const row of rows) {
    const key = ROW_TO_KEY.get(row.key);
    if (!key) continue;
    try {
      if (key === "schedule") {
        const value = parseBackupSchedule(row.value);
        if (value !== null) out.schedule = value;
      } else {
        const value = parseBackupRetention(row.value);
        if (value !== null) out.retention = value;
      }
    } catch {
      // stale row: env default / off stands
    }
  }
  return out;
}

/** Write a patch. null deletes the row (revert to env default / off). */
export async function setBackupConfig(
  db: Db,
  patch: Partial<Record<BackupSettingKey, string | number | null>>,
): Promise<void> {
  for (const key of Object.keys(BACKUP_SETTING_ROWS) as BackupSettingKey[]) {
    if (!(key in patch)) continue;
    const row = BACKUP_SETTING_ROWS[key];
    const value = patch[key];
    if (value === null) {
      await db.query("DELETE FROM settings WHERE key = $1", [row]);
      continue;
    }
    await db.query(
      `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [row, JSON.stringify(value)],
    );
  }
}