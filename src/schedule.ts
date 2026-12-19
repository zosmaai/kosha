/** Per-source worker schedule (Phase 7 / D1): on-change runs every tick;
 *  cron fires when a 5-field expression matches a minute in the window since
 *  the source last ran. The tick interval stays global — cron granularity is
 *  bounded by it (an expression finer than the interval fires every tick).
 *  Per-source cursors make every pass incremental, so a missed window costs
 *  freshness, not data. */

export interface SourceSchedule {
  mode: "on-change" | "cron";
  /** 5-field cron: minute hour day-of-month month day-of-week. Required when mode is "cron". */
  cron?: string;
}

export const DEFAULT_SCHEDULE: SourceSchedule = { mode: "on-change" };

/** Worker-down catch-up: a window longer than this runs unconditionally. */
const CATCH_UP_MS = 24 * 60 * 60 * 1000;

const FIELD_SPECS: { min: number; max: number }[] = [
  { min: 0, max: 59 }, // minute
  { min: 0, max: 23 }, // hour
  { min: 1, max: 31 }, // day of month
  { min: 1, max: 12 }, // month
  { min: 0, max: 7 }, // day of week (0 = Sunday; 7 normalizes to 0 below)
];

/** Parse one cron field into the set of values it matches: `*`, `*​/n`, `a-b`,
 *  comma-separated lists of those. A step needs `*` or a range. */
function parseCronField(field: string, spec: { min: number; max: number }): Set<number> | null {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) return null;
    const slash = trimmed.indexOf("/");
    const range = slash === -1 ? trimmed : trimmed.slice(0, slash);
    const step = slash === -1 ? 1 : Number(trimmed.slice(slash + 1));
    if (!Number.isInteger(step) || step < 1) return null;
    let lo = spec.min;
    let hi = spec.max;
    if (range !== "*") {
      const m = /^(\d+)(?:-(\d+))?$/.exec(range);
      if (!m) return null;
      if (slash !== -1 && m[2] === undefined) return null; // step needs * or a-b
      lo = Number(m[1]);
      hi = m[2] === undefined ? lo : Number(m[2]);
    }
    if (lo < spec.min || hi > spec.max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return values;
}

/** Parse a 5-field cron expression into per-field match sets; null if invalid. */
export function parseCron(expr: string): Set<number>[] | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets: Set<number>[] = [];
  for (let i = 0; i < 5; i++) {
    const set = parseCronField(parts[i], FIELD_SPECS[i]);
    if (!set) return null;
    sets.push(set);
  }
  const dow = sets[4];
  if (dow.delete(7)) dow.add(0); // 7 == Sunday
  return sets;
}

/** True when `at` matches the expression (local time). Invalid expr: false. */
export function cronMatches(expr: string, at: Date): boolean {
  const sets = parseCron(expr);
  if (!sets) return false;
  const [minute, hour, dom, month, dow] = sets;
  if (!minute.has(at.getMinutes()) || !hour.has(at.getHours())) return false;
  if (!month.has(at.getMonth() + 1)) return false;
  const parts = expr.trim().split(/\s+/);
  const domOk = dom.has(at.getDate());
  const dowOk = dow.has(at.getDay());
  // Standard cron rule: when both dom and dow are restricted, either match fires.
  if (parts[2] === "*") return dowOk;
  if (parts[4] === "*") return domOk;
  return domOk || dowOk;
}

/** True when the expression matches any minute in (since, until]. */
export function cronMatchesWindow(expr: string, since: Date, until: Date): boolean {
  if (parseCron(expr) === null) return false;
  const cursor = new Date(since.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1); // since is exclusive
  while (cursor.getTime() <= until.getTime()) {
    if (cronMatches(expr, cursor)) return true;
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return false;
}

/** Should this source run on the current tick? */
export function shouldRun(schedule: SourceSchedule, lastRunAt: Date | null, now: Date): boolean {
  if (schedule.mode !== "cron") return true;
  if (!schedule.cron) return false; // write-validated; defensive only
  if (lastRunAt === null) return true; // first pass ingests immediately
  if (now.getTime() - lastRunAt.getTime() > CATCH_UP_MS) return true;
  return cronMatchesWindow(schedule.cron, lastRunAt, now);
}

/** Validate + normalize a raw schedule (API/CLI input). Throws Error with a
 *  caller-safe message; web routes wrap it into BadInput. */
export function parseSchedule(raw: unknown): SourceSchedule {
  if (raw === undefined || raw === null) return { ...DEFAULT_SCHEDULE };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("schedule must be a JSON object");
  const obj = raw as Record<string, unknown>;
  const mode = obj.mode;
  if (mode === undefined || mode === "on-change") {
    if (obj.cron !== undefined) throw new Error('schedule.cron is only valid with mode "cron"');
    return { ...DEFAULT_SCHEDULE };
  }
  if (mode !== "cron") throw new Error(`schedule.mode must be "on-change" or "cron", got ${JSON.stringify(mode)}`);
  const cron = obj.cron;
  if (typeof cron !== "string" || parseCron(cron) === null) {
    throw new Error("schedule.cron must be a 5-field cron expression (minute hour dom month dow)");
  }
  return { mode: "cron", cron: cron.trim().replace(/\s+/g, " ") };
}
