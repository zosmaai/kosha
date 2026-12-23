import { parseRecallFusionWeights, parseRecallMinScore, type KoshaConfig } from "./config";
import type { Db } from "./db";

/** Runtime settings overrides (Phase 7 / D2): the DB wins over file/env for
 *  these keys only; everything else stays env-only. Env remains the default —
 *  a missing row, a stale row, or a missing table all fall back. */
export interface RuntimeSettings {
  recallMinScore?: number;
  recallFusionWeights?: [number, number];
  recallRerank?: boolean;
  /** "" disables the decision layer (same rule as config.ts). */
  decisionEndpoint?: string;
  /** Entity-level read governance kill-switch (settings row accessControl.enabled).
   *  Absent/false = off. DB-only: no env default. */
  accessControl?: boolean;
}

export const SETTING_KEYS = ["recallMinScore", "recallFusionWeights", "recallRerank", "decisionEndpoint", "accessControl"] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/** Setting key -> settings table row key. */
export const SETTING_ROWS: Record<SettingKey, string> = {
  recallMinScore: "recall.minScore",
  recallFusionWeights: "recall.fusionWeights",
  recallRerank: "recall.rerank",
  decisionEndpoint: "judge.endpoint",
  accessControl: "accessControl.enabled",
};
const ROW_TO_KEY = new Map(Object.entries(SETTING_ROWS).map(([key, row]) => [row, key as SettingKey]));

function parseRowValue(rowKey: string, value: unknown): [SettingKey, unknown] {
  const key = ROW_TO_KEY.get(rowKey);
  if (!key) throw new Error(`settings: unknown row "${rowKey}"`);
  switch (key) {
    case "recallMinScore":
      return [key, parseRecallMinScore(value)];
    case "recallFusionWeights":
      return [key, parseRecallFusionWeights(value)];
    case "recallRerank": {
      if (typeof value !== "boolean") throw new Error("settings: recall.rerank must be a boolean");
      return [key, value];
    }
    case "decisionEndpoint": {
      if (typeof value !== "string" || value.length > 200 || /\s/.test(value)) {
        throw new Error("settings: judge.endpoint must be a string of at most 200 chars without whitespace");
      }
      return [key, value];
    }
    case "accessControl": {
      if (typeof value !== "boolean") throw new Error("settings: accessControl.enabled must be a boolean");
      return [key, value];
    }
  }
}

/** Read all overrides. A stale/invalid row is dropped, never fatal (the
 *  env default stands — recall/ingest must not fail on a settings row). */
export async function getSettings(db: Pick<Db, "query">): Promise<RuntimeSettings> {
  const rows = await db.query<{ key: string; value: unknown }>("SELECT key, value FROM settings");
  const out: RuntimeSettings = {};
  for (const row of rows) {
    try {
      const [key, value] = parseRowValue(row.key, row.value);
      if (key === "recallMinScore") out.recallMinScore = value as number;
      else if (key === "recallFusionWeights") out.recallFusionWeights = value as [number, number];
      else if (key === "recallRerank") out.recallRerank = value as boolean;
      else if (key === "accessControl") out.accessControl = value as boolean;
      else out.decisionEndpoint = value as string;
    } catch {
      // stale row: env default wins
    }
  }
  return out;
}

export async function setSettings(db: Db, patch: Partial<Record<SettingKey, unknown>>): Promise<void> {
  for (const key of SETTING_KEYS) {
    if (!(key in patch)) continue;
    await db.query(
      `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [SETTING_ROWS[key], JSON.stringify(patch[key])],
    );
  }
}

export async function deleteSetting(db: Db, key: SettingKey): Promise<void> {
  await db.query("DELETE FROM settings WHERE key = $1", [SETTING_ROWS[key]]);
}

/** DB overrides win; file/env config is the default (spec §D2).
 *  "" endpoint disables the decision layer, same rule as loadConfig. */
export function mergeRuntimeConfig(cfg: KoshaConfig, settings: RuntimeSettings): KoshaConfig {
  return {
    ...cfg,
    ...(settings.recallMinScore !== undefined ? { recallMinScore: settings.recallMinScore } : {}),
    ...(settings.recallFusionWeights !== undefined ? { recallFusionWeights: settings.recallFusionWeights } : {}),
    ...(settings.recallRerank !== undefined ? { recallRerank: settings.recallRerank } : {}),
    ...(settings.decisionEndpoint !== undefined
      ? { decisionEndpoint: settings.decisionEndpoint === "" ? undefined : settings.decisionEndpoint }
      : {}),
  };
}
