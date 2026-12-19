# Kosha Growth Roadmap — Phase 7: Dashboard config UIs (D1 + D2) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin configures data sources (enable/scope/schedule/entity mapping, secrets via D0) and recall + judge settings entirely from the dashboard — wrapping Phase 6's C2 config API and Phase 2's A2 knobs in UI, effective immediately.

**Architecture:** Additive, in the codebase's established shape. Root: a `schedule` module (cron window-matching for the worker) and a `settings` module (`settings` table, DB overrides merged over file config). Web: a generic `isAdmin` gate (extracted from `isSourcesAdmin`), new `/api/settings` + `/api/secrets` routes, `schedule` support added to the existing sources API parsers, `runtimeDeps()` in `kosha.ts` (per-request settings merge), and two new pages (`/sources`, `/settings`) in the users-admin house style. The worker gates each source by schedule and re-merges settings per tick; existing behavior is the default (every row is `on-change`, so every tick runs it — identical to today).

**Tech Stack:** TypeScript (ESM, Node ≥ 24), Next.js 16 App Router (web workspace), vitest (root + web), `pg`, `@ui-sdk/react` components, Tailwind.

**Roadmap:** `docs/superpowers/roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md` §Phase 7.

**Phase:** Phase 7: Dashboard config UIs (D1 + D2). Tickets ZOS-385 (D1), ZOS-386 (D2). Phase 8 (backup subsystem) is out of scope.

---

## Requirements (from tickets + spec — do not re-derive)

- **ZOS-385 (D1):** Enable/disable sources, scopes, schedule (on-change vs cron), per-source entity mapping — wrap C2's config API/store in UI. Secrets via D0. Worker = separate compose service (already exists); this ticket adds the UI + schedule control. Done = admin enables a source + scopes + schedule from dashboard; worker runs it; secrets encrypted via D0.
- **ZOS-386 (D2):** Thresholds, rerank on/off, judge endpoint/model, entity scoping — A2 knobs admin-configurable, not env-var-only. Done = admin changes recall settings from UI; effective immediately.
- **Phase boundary health:** additive UI; APIs unchanged (new routes/fields are additive); tests green.
- **Locked decisions (ZOS-395):** validator = chat-LLM fallback, decision endpoint = precision upgrade, fail-closed fallback (decision 7). Do not re-litigate.

## Documented exclusions (decided here, with reasons — not gaps)

1. **Judge model is not a knob.** Phase 2 finding #2 (plan line 47): `decide()` takes no model id; the decision judge's model is server-side. Only the *endpoint* is exposed (`judge.endpoint`).
2. **Judge credentials via D0 have no consumer in v1.** `decide()` and the LLM clients send no auth header — there is no credential to store. The secrets route (`/api/secrets`, Task 8) is the D0 write surface when an auth-supporting endpoint appears.
3. **Entity scoping has no config knob.** Phase 2 mapping table (line 51): entity scoping works, no defect found; scoping is a per-call query parameter, not config. Nothing to expose.
4. **No source delete.** C2 built no DELETE API; disable is the source lifecycle. UI offers enable/disable only.
5. **CLI gets no `--schedule` flag.** The UI is the primary surface; the CLI remains list/add/enable/disable/store-key (local-admin fallback). Additive API fields keep both usable.
6. **Cron granularity is bounded by the worker tick interval.** `KOSHA_WORKER_INTERVAL_MS` stays global; an expression finer than the interval fires every tick. Documented in the UI hint and setup.md.

## File Structure

**Root (create):**
| File | Responsibility |
|---|---|
| `src/schedule.ts` | Per-source schedule type, cron parse/match, window rule, `shouldRun`, `parseSchedule` validation |
| `tests/schedule.test.ts` | Cron parsing, matching, window, catch-up, schedule validation |
| `src/settings.ts` | `settings` table access (`getSettings`/`setSettings`/`deleteSetting`), `mergeRuntimeConfig` |
| `tests/settings.test.ts` | Row mapping, upsert/delete SQL, merge precedence |

**Root (modify):**
| File | Change |
|---|---|
| `src/config.ts` | Export `parseRecallMinScore` / `parseRecallFusionWeights` (reuse for settings validation) |
| `src/schema.sql` | `sources.schedule` column; new `settings` table |
| `scripts/migrate.ts` | `ALTER TABLE sources ADD COLUMN IF NOT EXISTS schedule …` (fresh-DB ordering rule) |
| `src/sources.ts` | `SourceRow.schedule`; insert/update/list carry it |
| `scripts/worker.ts` | `tick()` gates rows by schedule; main loop re-merges settings per tick |
| `tests/sources.test.ts`, `tests/schema.test.ts`, `tests/migrate.test.ts`, `tests/worker.test.ts` | Schedule coverage + fixture updates |

**Web (create):**
| File | Responsibility |
|---|---|
| `web/src/lib/admin.ts` | Generic `isAdmin` gate (KOSHA_ADMIN_EMAILS) |
| `web/src/lib/admin.test.ts` | Gate tests (moved from sources.test.ts) |
| `web/src/lib/settings.ts` | `parseSettingsInput` — PUT body validation → BadInput |
| `web/src/app/api/settings/route.ts` | GET (signed-in) + PUT (admin) settings |
| `web/src/app/api/settings/routes.test.ts` | Gate + validation tests |
| `web/src/app/api/secrets/route.ts` | POST (admin) — store a D0 secret from the UI |
| `web/src/app/api/secrets/routes.test.ts` | Gate + name/value validation tests |
| `web/src/app/sources/page.tsx` | D1 page (server: gate + list) |
| `web/src/components/sources-admin.tsx` | D1 client UI: table, toggle, edit, add, secrets |
| `web/src/app/settings/page.tsx` | D2 page (server: gate) |
| `web/src/components/settings-form.tsx` | D2 client UI: knob form |

**Web (modify):**
| File | Change |
|---|---|
| `web/src/lib/sources.ts` | Drop `isSourcesAdmin`; parse `schedule` in input/patch |
| `web/src/lib/sources.test.ts` | Schedule parse tests; gate tests removed |
| `web/src/app/api/sources/route.ts`, `[id]/route.ts` | Use `isAdmin`; pass schedule through |
| `web/src/lib/kosha.ts` | Add `runtimeDeps()` (settings merge per call) |
| `web/src/app/api/recall/route.ts`, `api/remember/route.ts`, `api/capture/route.ts`, `lib/mcp-tools.ts` (recall + remember handlers) | Consume `runtimeDeps()` |
| `web/src/components/shell.tsx` | Nav: Sources, Settings |
| `docs/setup.md` | Dashboard-config section |

Task order: root primitives (schedule, settings) → schema/sources/worker → web gate + APIs → deps wiring → pages → nav/docs → full green.

---

### Task 1: Worktree + branch

**Files:** none (git only).

- [x] **Step 1: Create the Phase 7 worktree off main**

```bash
cd /home/arjun/code/pi-packages/kosha
git status --short   # expect clean (this plan doc is already committed on main)
git worktree add ../kosha-phase-7-dashboard-config-uis -b phase-7-dashboard-config-uis main
cd ../kosha-phase-7-dashboard-config-uis
```

Expected: worktree listed at `/home/arjun/code/pi-packages/kosha-phase-7-dashboard-config-uis`, branch `phase-7-dashboard-config-uis`.

- [x] **Step 2: Verify baseline green**

Run: `npm test && npm run typecheck`
Expected: root vitest + web vitest green; typechecks clean. (Phase 6 landed at 288 root + 92 web tests.)

---

### Task 2: Schedule module (`src/schedule.ts`)

**Files:**
- Create: `src/schedule.ts`
- Create: `tests/schedule.test.ts`

- [x] **Step 1: Write the failing tests**

Create `tests/schedule.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCHEDULE,
  cronMatches,
  cronMatchesWindow,
  parseCron,
  parseSchedule,
  shouldRun,
} from "../src/schedule";

describe("parseCron", () => {
  it("accepts a standard 5-field expression with *, lists, ranges, steps", () => {
    expect(parseCron("0 9 * * 1-5")).toHaveLength(5);
    expect(parseCron("*/15 * * * *")).toHaveLength(5);
    expect(parseCron("0,30 8-18 * * *")).toHaveLength(5);
  });

  it("normalizes day-of-week 7 to 0", () => {
    const sets = parseCron("0 0 * * 7")!;
    expect(sets[4].has(0)).toBe(true);
    expect(sets[4].has(7)).toBe(false);
  });

  it("rejects malformed expressions", () => {
    expect(parseCron("")).toBeNull();
    expect(parseCron("* * * *")).toBeNull(); // 4 fields
    expect(parseCron("60 * * * *")).toBeNull(); // minute out of range
    expect(parseCron("*/0 * * * *")).toBeNull(); // zero step
    expect(parseCron("5-2 * * * *")).toBeNull(); // reversed range
    expect(parseCron("5/2 * * * *")).toBeNull(); // step needs * or a range
    expect(parseCron("abc * * * *")).toBeNull();
  });
});

describe("cronMatches", () => {
  it("matches minute, hour, month, dow in local time", () => {
    const monday = new Date(2026, 11, 14, 9, 30); // Mon Dec 14 2026, 09:30 local
    expect(cronMatches("30 9 * * *", monday)).toBe(true);
    expect(cronMatches("30 9 * * 1", monday)).toBe(true); // dow 1 = Monday
    expect(cronMatches("31 9 * * *", monday)).toBe(false);
    expect(cronMatches("30 10 * * *", monday)).toBe(false);
  });

  it("applies the dom/dow OR rule when both are restricted", () => {
    const tuesday = new Date(2026, 11, 15, 9, 0); // Tue Dec 15 2026
    expect(cronMatches("0 9 15 * *", tuesday)).toBe(true); // dom matches
    expect(cronMatches("0 9 * * 2", tuesday)).toBe(true); // dow matches (Tue = 2)
    expect(cronMatches("0 9 16 * 3", tuesday)).toBe(false); // neither
  });
});

describe("cronMatchesWindow", () => {
  it("fires when any minute in (since, until] matches", () => {
    const since = new Date(2026, 11, 14, 8, 58);
    const until = new Date(2026, 11, 14, 9, 2);
    expect(cronMatchesWindow("0 9 * * *", since, until)).toBe(true); // 09:00 inside window
    expect(cronMatchesWindow("0 10 * * *", since, until)).toBe(false);
  });

  it("never fires on an invalid expression", () => {
    expect(cronMatchesWindow("nope", new Date(2026, 0, 1), new Date(2026, 0, 2))).toBe(false);
  });
});

describe("shouldRun", () => {
  const now = new Date(2026, 11, 14, 9, 0);

  it("on-change runs every tick", () => {
    expect(shouldRun(DEFAULT_SCHEDULE, null, now)).toBe(true);
    expect(shouldRun({ mode: "on-change" }, now, now)).toBe(true);
  });

  it("a cron source's first pass runs immediately", () => {
    expect(shouldRun({ mode: "cron", cron: "0 9 * * *" }, null, now)).toBe(true);
  });

  it("a cron source runs when the window since its last run matches", () => {
    const lastRun = new Date(2026, 11, 14, 8, 58);
    expect(shouldRun({ mode: "cron", cron: "0 9 * * *" }, lastRun, now)).toBe(true);
    expect(shouldRun({ mode: "cron", cron: "0 10 * * *" }, lastRun, now)).toBe(false);
  });

  it("catches up when the worker was down more than 24h", () => {
    const lastRun = new Date(now.getTime() - 25 * 60 * 60 * 1000);
    expect(shouldRun({ mode: "cron", cron: "0 9 * * *" }, lastRun, now)).toBe(true);
  });
});

describe("parseSchedule", () => {
  it("defaults to on-change and normalizes whitespace", () => {
    expect(parseSchedule(undefined)).toEqual(DEFAULT_SCHEDULE);
    expect(parseSchedule({ mode: "cron", cron: "  0   9 * * 1-5  " })).toEqual({ mode: "cron", cron: "0 9 * * 1-5" });
  });

  it("rejects invalid schedules", () => {
    expect(() => parseSchedule({ mode: "cron" })).toThrow(/cron/);
    expect(() => parseSchedule({ mode: "cron", cron: "every day" })).toThrow(/5-field/);
    expect(() => parseSchedule({ mode: "weekly" })).toThrow(/mode/);
    expect(() => parseSchedule({ mode: "on-change", cron: "0 9 * * *" })).toThrow(/only valid/);
    expect(() => parseSchedule("nope")).toThrow(/object/);
  });
});
```

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/schedule.test.ts`
Expected: FAIL — cannot resolve `../src/schedule`.

- [x] **Step 3: Write the implementation**

Create `src/schedule.ts`:

```ts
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
```

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/schedule.test.ts`
Expected: PASS (all describes).

- [x] **Step 5: Commit**

```bash
git add src/schedule.ts tests/schedule.test.ts
git commit -m "feat(schedule): per-source worker schedule — cron window matching (Phase 7 / D1)"
```

---

### Task 3: Settings module (`src/settings.ts`)

**Files:**
- Modify: `src/config.ts` (export two parsers)
- Create: `src/settings.ts`
- Create: `tests/settings.test.ts`

- [x] **Step 1: Write the failing tests**

Create `tests/settings.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_RECALL_FUSION_WEIGHTS, DEFAULT_RECALL_MIN_SCORE, type KoshaConfig } from "../src/config";
import { deleteSetting, getSettings, mergeRuntimeConfig, setSettings } from "../src/settings";
import { FakeDb } from "./fakes";

const cfg: KoshaConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  self: "arjun",
  agentNames: [],
  allowedDomains: [],
  recallMinScore: DEFAULT_RECALL_MIN_SCORE,
  recallFusionWeights: [...DEFAULT_RECALL_FUSION_WEIGHTS],
};

describe("getSettings", () => {
  it("maps known rows to typed overrides; unknown and stale rows are skipped", async () => {
    const db = new FakeDb(() => [
      { key: "recall.minScore", value: 3 },
      { key: "recall.fusionWeights", value: [2, 1] },
      { key: "recall.rerank", value: false },
      { key: "judge.endpoint", value: "http://decide/v1" },
      { key: "unknown.key", value: 1 },
      { key: "recall.minScore", value: 99 }, // stale row: dropped, not fatal
    ]);
    expect(await getSettings(db)).toEqual({
      recallMinScore: 3,
      recallFusionWeights: [2, 1],
      recallRerank: false,
      decisionEndpoint: "http://decide/v1",
    });
  });

  it("returns {} when the table is empty", async () => {
    expect(await getSettings(new FakeDb(() => []))).toEqual({});
  });
});

describe("setSettings / deleteSetting", () => {
  it("upserts each key under its row name", async () => {
    const db = new FakeDb();
    await setSettings(db, { recallMinScore: 1, decisionEndpoint: "" });
    expect(db.calls).toHaveLength(2);
    expect(db.calls[0].sql).toContain("ON CONFLICT (key)");
    expect(db.calls[0].params).toEqual(["recall.minScore", JSON.stringify(1)]);
    expect(db.calls[1].params).toEqual(["judge.endpoint", JSON.stringify("")]);
  });

  it("deletes by row name", async () => {
    const db = new FakeDb();
    await deleteSetting(db, "recallRerank");
    expect(db.calls[0].sql).toContain("DELETE FROM settings");
    expect(db.calls[0].params).toEqual(["recall.rerank"]);
  });
});

describe("mergeRuntimeConfig", () => {
  it("DB overrides win; unset keys keep file/env values", () => {
    const merged = mergeRuntimeConfig(cfg, { recallMinScore: 4, recallRerank: true });
    expect(merged.recallMinScore).toBe(4);
    expect(merged.recallRerank).toBe(true);
    expect(merged.recallFusionWeights).toEqual(cfg.recallFusionWeights);
    expect(merged.dsn).toBe(cfg.dsn);
  });

  it('"" endpoint disables the decision layer (config.ts rule)', () => {
    const withEndpoint = { ...cfg, decisionEndpoint: "http://decide" };
    expect(mergeRuntimeConfig(withEndpoint, { decisionEndpoint: "" }).decisionEndpoint).toBeUndefined();
    expect(mergeRuntimeConfig(withEndpoint, { decisionEndpoint: "http://other" }).decisionEndpoint).toBe("http://other");
    expect(mergeRuntimeConfig(withEndpoint, {}).decisionEndpoint).toBe("http://decide");
  });
});
```

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/settings.test.ts`
Expected: FAIL — cannot resolve `../src/settings`.

- [x] **Step 3: Export the config parsers**

In `src/config.ts`, add `export` to these two function declarations (bodies unchanged):

```ts
export function parseRecallMinScore(value: unknown): number {
```

```ts
export function parseRecallFusionWeights(value: unknown): [number, number] {
```

(`parseRecallRerank` stays private — settings demand strict booleans.)

- [x] **Step 4: Write the implementation**

Create `src/settings.ts`:

```ts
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
}

export const SETTING_KEYS = ["recallMinScore", "recallFusionWeights", "recallRerank", "decisionEndpoint"] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/** Setting key -> settings table row key. */
export const SETTING_ROWS: Record<SettingKey, string> = {
  recallMinScore: "recall.minScore",
  recallFusionWeights: "recall.fusionWeights",
  recallRerank: "recall.rerank",
  decisionEndpoint: "judge.endpoint",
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
  }
}

/** Read all overrides. A stale/invalid row is dropped, never fatal (the
 *  env default stands — recall/ingest must not fail on a settings row). */
export async function getSettings(db: Db): Promise<RuntimeSettings> {
  const rows = await db.query<{ key: string; value: unknown }>("SELECT key, value FROM settings");
  const out: RuntimeSettings = {};
  for (const row of rows) {
    try {
      const [key, value] = parseRowValue(row.key, row.value);
      if (key === "recallMinScore") out.recallMinScore = value as number;
      else if (key === "recallFusionWeights") out.recallFusionWeights = value as [number, number];
      else if (key === "recallRerank") out.recallRerank = value as boolean;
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
```

- [x] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/settings.test.ts tests/config.test.ts`
Expected: PASS both (config tests prove the export change broke nothing).

- [x] **Step 6: Commit**

```bash
git add src/config.ts src/settings.ts tests/settings.test.ts
git commit -m "feat(settings): DB-backed runtime settings store with env fallback (Phase 7 / D2)"
```

---

### Task 4: Schema + sources schedule support

**Files:**
- Modify: `src/schema.sql` (sources table + new settings table)
- Modify: `scripts/migrate.ts` (ADD COLUMN for existing DBs)
- Modify: `src/sources.ts` (SourceRow.schedule; insert/update/list)
- Modify: `tests/sources.test.ts`, `tests/schema.test.ts`, `tests/migrate.test.ts`, `tests/worker.test.ts`, `tests/adapters.test.ts`, `tests/google.test.ts`, `tests/sources-cli.test.ts`

- [x] **Step 1: Update the tests (they fail on missing schedule)**

In `tests/sources.test.ts`:

1. Add `schedule: { mode: "on-change" },` to the `row` fixture (after `enabled: true,`).
2. Replace the insertSource params assertion:

```ts
    expect(call.params).toEqual([
      "google",
      "someone",
      JSON.stringify({ mailboxes: [{ email: "a@b.c" }] }),
      null,
      false,
      JSON.stringify({ mode: "on-change" }),
    ]);
```

3. Add two tests inside `describe("sources accessors")`:

```ts
  it("insertSource carries a schedule; updateSource patches it", async () => {
    const db = new FakeDb(() => [row]);
    await insertSource(db, { adapter: "google", entity: "someone", config: {}, schedule: { mode: "cron", cron: "0 9 * * 1-5" } });
    expect(db.calls[0].params).toContain(JSON.stringify({ mode: "cron", cron: "0 9 * * 1-5" }));
    const db2 = new FakeDb(() => [row]);
    await updateSource(db2, "s1", { schedule: { mode: "on-change" } });
    expect(db2.calls[0].sql).toContain("schedule = $1");
    expect(db2.calls[0].params).toContain(JSON.stringify({ mode: "on-change" }));
  });

  it("listSources defaults a missing schedule", async () => {
    const db = new FakeDb(() => [{ ...row, schedule: null }]);
    expect((await listSources(db))[0].schedule).toEqual({ mode: "on-change" });
  });
```

In `tests/schema.test.ts`, add inside the top-level describe:

```ts
  it("declares the schedule column and the settings table", () => {
    expect(schema).toMatch(/schedule\s+jsonb NOT NULL DEFAULT '\{"mode":"on-change"\}'/);
    expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS settings \(/);
  });
```

In `tests/migrate.test.ts`, add inside `describe("runMigrations")`:

```ts
  it("adds the sources.schedule column after the schema has created sources (fresh-DB safe)", async () => {
    const db = new FakeDb();
    await runMigrations(db, 768);
    const sqls = db.calls.map((c) => c.sql);
    const create = sqls.findIndex((s) => s.includes("CREATE TABLE IF NOT EXISTS sources"));
    const alter = sqls.findIndex((s) => s.includes("ADD COLUMN IF NOT EXISTS schedule"));
    expect(create).toBeGreaterThan(-1);
    expect(alter).toBeGreaterThan(create);
  });
```

Fixture updates for the other `satisfies SourceRow` literals (typecheck fails on the missing required field; `as const` keeps the mode literal):

- `tests/worker.test.ts:22` — add `schedule: { mode: "on-change" as const },` after `enabled: true,`.
- `tests/adapters.test.ts:10`, `tests/google.test.ts:625`, `tests/sources-cli.test.ts:23` — add `schedule: { mode: "on-change" as const },` after `enabled: …,`.

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/sources.test.ts tests/schema.test.ts tests/migrate.test.ts`
Expected: FAIL — schedule column/table absent, insert params mismatch.

- [x] **Step 3: Schema**

In `src/schema.sql`, inside the `sources` CREATE TABLE, after the `enabled` line add:

```sql
  schedule    jsonb NOT NULL DEFAULT '{"mode":"on-change"}'::jsonb,
```

After the `sources_enabled` index line, add:

```sql
-- Runtime settings overrides (Phase 7 / D2): admin-tunable knobs in the DB
-- instead of env files. The web layer merges them over file config per
-- request; the worker per tick. Env stays the default — a missing row falls back.
CREATE TABLE IF NOT EXISTS settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
```

- [x] **Step 4: Migration for existing DBs**

In `scripts/migrate.ts`, inside `runMigrations`, after the `content_hash` ALTER line add:

```ts
  // Per-source worker schedule (Phase 7 / D1). Same fresh-DB ordering rule as
  // bio: an existing DB gets the column here; a fresh DB gets it from CREATE TABLE.
  await db.query(
    `ALTER TABLE sources ADD COLUMN IF NOT EXISTS schedule jsonb NOT NULL DEFAULT '{"mode":"on-change"}'::jsonb`,
  );
```

- [x] **Step 5: Sources accessors**

In `src/sources.ts`:

1. Add the import:

```ts
import { DEFAULT_SCHEDULE, type SourceSchedule } from "./schedule";
```

2. Add to `SourceRow` (after `enabled`):

```ts
  schedule: SourceSchedule;
```

3. Update COLUMNS:

```ts
const COLUMNS = "id, adapter, entity, config, secret, enabled, schedule, cursor, last_run_at, last_error";
```

4. In `listSources`'s map, add:

```ts
    schedule: (row.schedule as SourceSchedule | undefined) ?? DEFAULT_SCHEDULE,
```

5. `insertSource`: widen the input type with `schedule?: SourceSchedule;` and change the statement to:

```ts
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
```

6. `updateSource`: widen the patch type with `schedule?: SourceSchedule;` and add after the `config` block:

```ts
  if (patch.schedule !== undefined) {
    params.push(JSON.stringify(patch.schedule));
    sets.push(`schedule = $${params.length}::jsonb`);
  }
```

- [x] **Step 6: Run tests to verify they pass**

Run: `npx vitest run tests/sources.test.ts tests/schema.test.ts tests/migrate.test.ts tests/worker.test.ts tests/adapters.test.ts tests/google.test.ts tests/sources-cli.test.ts`
Expected: PASS (all schedule fixtures updated in Step 1).

- [x] **Step 7: Commit**

```bash
git add src/schema.sql scripts/migrate.ts src/sources.ts tests/sources.test.ts tests/schema.test.ts tests/migrate.test.ts
git commit -m "feat(schema): sources.schedule column + settings table (Phase 7 / D1+D2)"
```

---

### Task 5: Worker — schedule gating + per-tick settings merge

**Files:**
- Modify: `scripts/worker.ts`
- Modify: `tests/worker.test.ts`

- [x] **Step 1: Write the failing tests**

In `tests/worker.test.ts` (the `row` fixture already carries `schedule` from Task 4):

1. Add this test inside the `describe("tick")` block (the describe that already contains "tick isolates source failures"):

```ts
  it("tick skips cron sources whose window does not match; on-change runs every tick", async () => {
    const now = new Date(2026, 11, 14, 9, 0); // Mon 09:00 local
    const runs: string[] = [];
    const fake: Adapter = {
      type: "fake",
      parseConfig: () => ({}),
      collect: async (r: SourceRow) => {
        runs.push(r.id);
        return { items: [], cursor: {} };
      },
    };
    const d = deps([], {
      db: new FakeDb((sql) => {
        if (sql.includes("FROM sources")) {
          return [
            { ...row, id: "hit", schedule: { mode: "cron", cron: "0 9 * * *" }, last_run_at: new Date(2026, 11, 14, 8, 58).toISOString() },
            { ...row, id: "miss", schedule: { mode: "cron", cron: "0 10 * * *" }, last_run_at: new Date(2026, 11, 14, 8, 58).toISOString() },
            { ...row, id: "always", last_run_at: now.toISOString() },
          ];
        }
        return [];
      }),
    });
    await tick(d, { fake }, now);
    expect(runs).toEqual(["hit", "always"]);
  });
```

(The file already imports `Adapter`, `SourceRow`, `FakeDb`, `tick`.)

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/worker.test.ts`
Expected: FAIL — `tick` takes 2 args; the new 3rd-arg call and gating are unimplemented (TS error at runtime is fine: vitest runs TS directly; expect a TypeError or wrong runs).

- [x] **Step 3: Implement**

In `scripts/worker.ts`:

1. Add imports:

```ts
import { DEFAULT_SCHEDULE, shouldRun } from "../src/schedule";
import { getSettings, mergeRuntimeConfig, type RuntimeSettings } from "../src/settings";
```

2. Change the `tick` signature and gate each row:

```ts
export async function tick(deps: WorkerDeps, adapters: Record<string, Adapter> = ADAPTERS, now: Date = new Date()): Promise<void> {
```

and inside the `for (const row of rows)` loop, as the first statement:

```ts
    if (!shouldRun(row.schedule ?? DEFAULT_SCHEDULE, row.last_run_at ? new Date(row.last_run_at) : null, now)) continue;
```

3. Replace the main block's deps construction (from `const cfg = loadConfig(...)` to the end of the file's `if (process.argv[1] ...)` block) with:

```ts
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  const embed = createEmbedder(cfg);
  const log = (line: string) => console.log(line);
  const raw = process.env.KOSHA_WORKER_INTERVAL_MS;
  const intervalMs = raw === undefined ? DEFAULT_INTERVAL_MS : Number(raw);
  if (!Number.isFinite(intervalMs) || intervalMs < 5_000) {
    console.error(`kosha worker: KOSHA_WORKER_INTERVAL_MS must be a number >= 5000, got ${JSON.stringify(raw)}`);
    process.exit(1);
  }
  let running = false;
  const runTick = async (): Promise<void> => {
    // Phase 7 / D2: dashboard settings merge per tick — judge/validator
    // overrides take effect without a restart. A pre-migration tick (no
    // settings table yet) falls back to file config.
    let settings: RuntimeSettings = {};
    try {
      settings = await getSettings(db);
    } catch {
      // settings table missing: env defaults stand
    }
    const merged = mergeRuntimeConfig(cfg, settings);
    const decision = createDecisionDeps(merged);
    const deps: WorkerDeps = {
      db,
      cfg: merged,
      embed,
      judge: decision.judge ?? createJudge(merged),
      distill: createDistiller(merged),
      validate: decision.validate,
      log,
    };
    await tick(deps);
  };
  const guarded = (): void => {
    if (running) return; // never overlap ticks
    running = true;
    runTick()
      .catch((error: unknown) => log(`worker: tick failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        running = false;
      });
  };
  guarded();
  const timer = setInterval(guarded, intervalMs);
  const stop = async (): Promise<void> => {
    clearInterval(timer);
    await db.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
```

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/worker.test.ts`
Expected: PASS (existing tick tests pass — fixtures now carry `schedule`, default on-change runs every tick; the new test passes).

- [x] **Step 5: Commit**

```bash
git add scripts/worker.ts tests/worker.test.ts
git commit -m "feat(worker): per-source schedule gating + per-tick settings merge (Phase 7 / D1+D2)"
```

---

### Task 6: Generic admin gate (`web/src/lib/admin.ts`)

**Files:**
- Create: `web/src/lib/admin.ts`
- Create: `web/src/lib/admin.test.ts`
- Modify: `web/src/lib/sources.ts` (remove `isSourcesAdmin`)
- Modify: `web/src/app/api/sources/route.ts`, `web/src/app/api/sources/[id]/route.ts`
- Modify: `web/src/lib/sources.test.ts` (gate tests move out)

- [x] **Step 1: Write the failing tests**

Create `web/src/lib/admin.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { isAdmin } from "./admin";

const user = { email: "a@b.c" };

describe("isAdmin", () => {
  it("rejects anonymous callers", () => {
    expect(isAdmin(null)).toBe(false);
  });

  it("checks the comma-separated allowlist case-insensitively", () => {
    const env = { KOSHA_ADMIN_EMAILS: "admin@x.com, ops@y.z " };
    expect(isAdmin({ email: "Admin@X.com" }, env)).toBe(true);
    expect(isAdmin({ email: "ops@y.z" }, env)).toBe(true);
    expect(isAdmin({ email: "a@b.c" }, env)).toBe(false);
  });

  it("allows any signed-in user when the allowlist is unset", () => {
    expect(isAdmin(user, {})).toBe(true);
    expect(isAdmin(user, { KOSHA_ADMIN_EMAILS: "" })).toBe(true);
  });
});
```

In `web/src/lib/sources.test.ts`: delete the `describe("isAdmin"/"sources API admin gate")` block that tests `isSourcesAdmin` (its three cases now live in admin.test.ts) and drop `isSourcesAdmin` from the import line.

- [x] **Step 2: Run tests to verify they fail**

Run: `cd web && npx vitest run src/lib/admin.test.ts src/lib/sources.test.ts`
Expected: FAIL — `./admin` does not exist.

- [x] **Step 3: Implement**

Create `web/src/lib/admin.ts`:

```ts
/** KOSHA_ADMIN_EMAILS gate (comma-separated, case-insensitive). Unset = any
 *  signed-in user (single-box default); the CLI `sources` command remains the
 *  local-admin fallback. */
export function isAdmin(user: { email: string } | null, env: Record<string, string | undefined> = process.env): boolean {
  if (!user) return false;
  const allow = (env.KOSHA_ADMIN_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (allow.length === 0) return true;
  return allow.includes(user.email.toLowerCase());
}
```

In `web/src/lib/sources.ts`: delete the `isSourcesAdmin` function and its doc comment (the file keeps `SourceInput`, `objectField`, `parseSourceInput`, `parseSourcePatch` and the `normalizeName`/`BadInput` imports).

In `web/src/app/api/sources/route.ts` and `web/src/app/api/sources/[id]/route.ts`: replace `import { parseSourceInput, isSourcesAdmin } from "@/lib/sources";` (resp. `parseSourcePatch`) with:

```ts
import { isAdmin } from "@/lib/admin";
import { parseSourceInput } from "@/lib/sources";
```

(and the `parseSourcePatch` variant for `[id]`), and replace `isSourcesAdmin(user)` with `isAdmin(user)`. Keep the 403 message `"sources admin required (KOSHA_ADMIN_EMAILS)"` unchanged.

- [x] **Step 4: Run tests to verify they pass**

Run: `cd web && npx vitest run src/lib/admin.test.ts src/lib/sources.test.ts src/app/api/sources/routes.test.ts`
Expected: PASS all three (routes.test.ts still exercises the gate through the routes).

- [x] **Step 5: Commit**

```bash
git add web/src/lib/admin.ts web/src/lib/admin.test.ts web/src/lib/sources.ts web/src/lib/sources.test.ts web/src/app/api/sources/route.ts "web/src/app/api/sources/[id]/route.ts"
git commit -m "refactor(web): generic isAdmin gate; sources routes reuse it (Phase 7 prep)"
```

---

### Task 7: Settings API (`/api/settings`)

**Files:**
- Create: `web/src/lib/settings.ts`
- Create: `web/src/app/api/settings/route.ts`
- Create: `web/src/app/api/settings/routes.test.ts`

- [x] **Step 1: Write the failing tests**

Create `web/src/app/api/settings/routes.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PUT } from "./route";
import { getUser } from "@/lib/session";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/session", () => ({ getUser: vi.fn() }));
vi.mock("@/lib/kosha", () => ({
  koshaDeps: vi.fn(() => ({
    db: {},
    cfg: { recallMinScore: 2, recallFusionWeights: [1, 1], recallRerank: undefined, decisionEndpoint: undefined },
  })),
}));
vi.mock("@kosha/settings", () => ({
  // web/src/lib/settings.ts iterates SETTING_KEYS — mock must export it too.
  SETTING_KEYS: ["recallMinScore", "recallFusionWeights", "recallRerank", "decisionEndpoint"],
  getSettings: vi.fn(async () => ({})),
  setSettings: vi.fn(async () => {}),
  deleteSetting: vi.fn(async () => {}),
}));

const user = { id: "u1", name: "A", email: "a@b.c", entity: "arjun" };
const put = (body: unknown) =>
  new Request("http://localhost/api/settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("settings API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.KOSHA_ADMIN_EMAILS;
  });

  it("GET rejects anonymous callers", async () => {
    vi.mocked(getUser).mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it("PUT rejects signed-in non-admins with 403 when the allowlist is set", async () => {
    vi.mocked(getUser).mockResolvedValue(user);
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    const res = await PUT(put({ recallMinScore: 3 }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("KOSHA_ADMIN_EMAILS") });
  });

  it("admins save validated values; null reverts a key", async () => {
    vi.mocked(getUser).mockResolvedValue({ ...user, email: "Admin@X.com" });
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    const res = await PUT(put({ recallMinScore: 3, recallRerank: null }));
    expect(res.status).toBe(200);
    const { setSettings, deleteSetting } = await import("@kosha/settings");
    expect(setSettings).toHaveBeenCalledWith(expect.anything(), { recallMinScore: 3 });
    expect(deleteSetting).toHaveBeenCalledWith(expect.anything(), "recallRerank");
  });

  it("rejects bad values and empty patches with 400", async () => {
    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(getUser).mockResolvedValue(user);
    expect((await PUT(put({ recallMinScore: 99 }))).status).toBe(400);
    expect((await PUT(put({ recallRerank: "yes" }))).status).toBe(400);
    expect((await PUT(put({ nope: 1 }))).status).toBe(400);
    expect((await PUT(put({}))).status).toBe(400);
  });
});
```

- [x] **Step 2: Run tests to verify they fail**

Run: `cd web && npx vitest run src/app/api/settings/routes.test.ts`
Expected: FAIL — route does not exist.

- [x] **Step 3: Write the parser**

Create `web/src/lib/settings.ts`:

```ts
import { parseRecallFusionWeights, parseRecallMinScore } from "@kosha/config";
import { SETTING_KEYS, type SettingKey } from "@kosha/settings";
import { BadInput } from "./validate";

export type SettingsPatch = Partial<Record<SettingKey, unknown | null>>;

function validateKey(key: SettingKey, value: unknown): unknown {
  switch (key) {
    case "recallMinScore":
      return parseRecallMinScore(value); // throws on bad shape
    case "recallFusionWeights":
      return parseRecallFusionWeights(value);
    case "recallRerank":
      if (typeof value !== "boolean") throw new BadInput("recallRerank must be a boolean");
      return value;
    case "decisionEndpoint":
      if (typeof value !== "string" || value.length > 200 || /\s/.test(value)) {
        throw new BadInput('decisionEndpoint must be a string of at most 200 chars without whitespace ("" disables)');
      }
      return value;
  }
}

/** Validate a PUT body: each known key gets a validated value or null (revert
 *  to the file/env default). Unknown keys are ignored; an all-unknown body is
 *  "nothing to update". Parser errors become BadInput (400). */
export function parseSettingsInput(input: unknown): SettingsPatch {
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new BadInput("body must be a JSON object");
  const body = input as Record<string, unknown>;
  const patch: SettingsPatch = {};
  for (const key of SETTING_KEYS) {
    if (!(key in body)) continue;
    const value = body[key];
    if (value === null) {
      patch[key] = null;
      continue;
    }
    try {
      patch[key] = validateKey(key, value);
    } catch (error) {
      throw new BadInput(error instanceof Error ? error.message : String(error));
    }
  }
  if (Object.keys(patch).length === 0) throw new BadInput(`nothing to update (keys: ${SETTING_KEYS.join(", ")})`);
  return patch;
}
```

- [x] **Step 4: Write the route**

Create `web/src/app/api/settings/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { getUser } from "@/lib/session";
import { koshaDeps } from "@/lib/kosha";
import { isAdmin } from "@/lib/admin";
import { parseSettingsInput } from "@/lib/settings";
import { deleteSetting, getSettings, setSettings, type SettingKey } from "@kosha/settings";

export async function GET() {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const { db, cfg } = koshaDeps();
    return json({
      settings: await getSettings(db),
      defaults: {
        recallMinScore: cfg.recallMinScore,
        recallFusionWeights: cfg.recallFusionWeights,
        recallRerank: cfg.recallRerank ?? null,
        decisionEndpoint: cfg.decisionEndpoint ?? "",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  if (!isAdmin(user)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  try {
    const patch = parseSettingsInput(await request.json());
    const { db } = koshaDeps();
    for (const [key, value] of Object.entries(patch) as [SettingKey, unknown | null][]) {
      if (value === null) await deleteSetting(db, key);
      else await setSettings(db, { [key]: value });
    }
    return json({ settings: await getSettings(db) });
  } catch (error) {
    return errorResponse(error);
  }
}
```

- [x] **Step 5: Run tests to verify they pass**

Run: `cd web && npx vitest run src/app/api/settings/routes.test.ts`
Expected: PASS.

- [x] **Step 6: Commit**

```bash
git add web/src/lib/settings.ts web/src/app/api/settings/
git commit -m "feat(web): settings API — admin CRUD over runtime settings (Phase 7 / D2)"
```

---

### Task 8: Secrets API (`/api/secrets`)

**Files:**
- Create: `web/src/app/api/secrets/route.ts`
- Create: `web/src/app/api/secrets/routes.test.ts`

- [x] **Step 1: Write the failing tests**

Create `web/src/app/api/secrets/routes.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { getUser } from "@/lib/session";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/session", () => ({ getUser: vi.fn() }));
vi.mock("@/lib/kosha", () => ({ koshaDeps: vi.fn(() => ({ db: {} })) }));
vi.mock("@kosha/secrets", () => ({
  setSecret: vi.fn(async () => {}),
  loadSecretsKey: vi.fn(() => Buffer.alloc(32)),
}));

const user = { id: "u1", name: "A", email: "a@b.c", entity: "arjun" };
const post = (body: unknown) =>
  new Request("http://localhost/api/secrets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const validKey = JSON.stringify({
  client_email: "sa@project.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
});

describe("secrets API admin gate + validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.KOSHA_ADMIN_EMAILS;
  });

  it("rejects unauthenticated callers with 401", async () => {
    vi.mocked(getUser).mockResolvedValue(null);
    expect((await POST(post({ name: "k", value: "v" }))).status).toBe(401);
  });

  it("rejects signed-in non-admins with 403 when the allowlist is set", async () => {
    vi.mocked(getUser).mockResolvedValue(user);
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    expect((await POST(post({ name: "k", value: "v" }))).status).toBe(403);
  });

  it("rejects bad names and empty values with 400", async () => {
    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(getUser).mockResolvedValue(user);
    expect((await POST(post({ name: "../etc", value: "v" }))).status).toBe(400);
    expect((await POST(post({ name: "has space", value: "v" }))).status).toBe(400);
    expect((await POST(post({ name: "k", value: "  " }))).status).toBe(400);
  });

  it("validates google-shaped keys like the CLI store-key heuristic", async () => {
    vi.mocked(getUser).mockResolvedValue(user);
    expect((await POST(post({ name: "google-sa", value: "not json" }))).status).toBe(400);
    const ok = await POST(post({ name: "google-sa", value: validKey }));
    expect(ok.status).toBe(201);
    const { setSecret } = await import("@kosha/secrets");
    expect(setSecret).toHaveBeenCalledWith(expect.anything(), expect.anything(), "google-sa", validKey);
  });

  it("stores plain (non-google) secrets without key validation", async () => {
    vi.mocked(getUser).mockResolvedValue(user);
    expect((await POST(post({ name: "backup-dest", value: "s3://bucket" }))).status).toBe(201);
  });
});
```

- [x] **Step 2: Run tests to verify they fail**

Run: `cd web && npx vitest run src/app/api/secrets/routes.test.ts`
Expected: FAIL — route does not exist.

- [x] **Step 3: Write the route**

Create `web/src/app/api/secrets/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { getUser } from "@/lib/session";
import { koshaDeps } from "@/lib/kosha";
import { isAdmin } from "@/lib/admin";
import { GoogleAuthError, parseServiceAccount } from "@kosha/google";
import { loadSecretsKey, setSecret } from "@kosha/secrets";

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9/_-]*$/;

/** Store a D0 secret from the dashboard (Phase 7 / D1): name + plaintext,
 *  encrypted at rest. Mirrors the CLI store-key rules, including the
 *  google-name heuristic. */
export async function POST(request: Request) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  if (!isAdmin(user)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const name = body.name;
    const value = body.value;
    if (typeof name !== "string" || !NAME_RE.test(name) || name.length > 100) {
      return json({ error: "name must match [A-Za-z0-9/_-] (at most 100 chars)" }, 400);
    }
    if (typeof value !== "string" || !value.trim() || value.length > 20_000) {
      return json({ error: "value must be a non-empty string (at most 20000 chars)" }, 400);
    }
    // shortcut: parity with CLI store-key heuristic — google-shaped names get
    // service-account validation; a wrong shape here saves a broken worker tick.
    if (/google/i.test(name)) {
      try {
        parseServiceAccount(value.trim());
      } catch (error) {
        if (error instanceof GoogleAuthError) return json({ error: error.message }, 400);
        throw error;
      }
    }
    const { db } = koshaDeps();
    await setSecret(db, loadSecretsKey(), name, value.trim());
    return json({ stored: name }, 201);
  } catch (error) {
    return errorResponse(error);
  }
}
```

- [x] **Step 4: Run tests to verify they pass**

Run: `cd web && npx vitest run src/app/api/secrets/routes.test.ts`
Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add web/src/app/api/secrets/
git commit -m "feat(web): secrets API — store D0 secrets from the dashboard (Phase 7 / D1)"
```

---

### Task 9: Sources API — schedule support

**Files:**
- Modify: `web/src/lib/sources.ts` (parse `schedule` in input/patch)
- Modify: `web/src/lib/sources.test.ts`
- Modify: `web/src/app/api/sources/route.ts`, `[id]/route.ts` only if needed (they spread the parsed input/patch — verify, likely no change)

- [x] **Step 1: Write the failing tests**

In `web/src/lib/sources.test.ts`, add inside `describe("parseSourceInput")`:

```ts
  it("carries a validated schedule", () => {
    expect(
      parseSourceInput({ adapter: "sessions", entity: "someone", schedule: { mode: "cron", cron: "0 9 * * 1-5" } }).schedule,
    ).toEqual({ mode: "cron", cron: "0 9 * * 1-5" });
    expect(() => parseSourceInput({ adapter: "sessions", entity: "someone", schedule: { mode: "weekly" } })).toThrow(BadInput);
    expect(() => parseSourceInput({ adapter: "sessions", entity: "someone", schedule: "daily" })).toThrow(BadInput);
  });
```

and inside `describe("parseSourcePatch")`:

```ts
  it("patches a validated schedule", () => {
    expect(parseSourcePatch({ schedule: { mode: "on-change" } })).toEqual({ schedule: { mode: "on-change" } });
    expect(() => parseSourcePatch({ schedule: { mode: "cron", cron: "nope" } })).toThrow(BadInput);
  });
```

- [x] **Step 2: Run tests to verify they fail**

Run: `cd web && npx vitest run src/lib/sources.test.ts`
Expected: FAIL — schedule ignored by the parsers.

- [x] **Step 3: Implement**

In `web/src/lib/sources.ts`:

1. Add the import:

```ts
import { parseSchedule, type SourceSchedule } from "@kosha/schedule";
```

2. Widen `SourceInput` with `schedule?: SourceSchedule;`.

3. In `parseSourceInput`, before the return, add:

```ts
  let schedule: SourceSchedule | undefined;
  if (body.schedule !== undefined) {
    try {
      schedule = parseSchedule(body.schedule);
    } catch (error) {
      throw new BadInput(error instanceof Error ? error.message : String(error));
    }
  }
```

and add `...(schedule ? { schedule } : {}),` to the returned object.

4. Widen `parseSourcePatch`'s return type with `schedule?: SourceSchedule;` and, before the empty-patch check, add:

```ts
  if (body.schedule !== undefined) {
    try {
      patch.schedule = parseSchedule(body.schedule);
    } catch (error) {
      throw new BadInput(error instanceof Error ? error.message : String(error));
    }
  }
```

5. Routes: `POST` already calls `insertSource(db, { ...input, config })` — `input.schedule` flows through (Task 4 widened `insertSource`). `PATCH` already calls `updateSource(db, id, patch)` — `patch.schedule` flows through. Verify both; change nothing if the spread carries it.

- [x] **Step 4: Run tests to verify they pass**

Run: `cd web && npx vitest run src/lib/sources.test.ts src/app/api/sources/routes.test.ts`
Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add web/src/lib/sources.ts web/src/lib/sources.test.ts
git commit -m "feat(web): sources API accepts per-source schedule (Phase 7 / D1)"
```

---

### Task 10: `runtimeDeps()` — settings effective immediately

**Files:**
- Modify: `web/src/lib/kosha.ts`
- Modify: `web/src/app/api/recall/route.ts`, `web/src/app/api/remember/route.ts`, `web/src/app/api/capture/route.ts`, `web/src/lib/mcp-tools.ts` (recall + remember handlers only)

- [x] **Step 1: Rework kosha.ts**

Replace the whole of `web/src/lib/kosha.ts` with:

```ts
import "server-only";
import { loadConfig, type KoshaConfig } from "@kosha/config";
import { createDb, type Db } from "@kosha/db";
import { createDecisionDeps } from "@kosha/decision-deps";
import { createEmbedder, type Embedder } from "@kosha/embed";
import { createDistiller, createJudge, type Distiller, type Judge } from "@kosha/llm";
import type { Reranker } from "@kosha/reranker";
import { getSettings, mergeRuntimeConfig, type RuntimeSettings } from "@kosha/settings";
import type { Validator } from "@kosha/validator";

interface Deps {
  cfg: KoshaConfig;
  db: Db;
  embed: Embedder;
  judge: Judge;
  distill: Distiller;
  validate?: Validator;
  rerank?: Reranker;
  recallMinScore: number;
  recallWeights: [number, number];
}

interface Base {
  cfg: KoshaConfig;
  db: Db;
  embed: Embedder;
}

let cached: Base | undefined;

/** One config read, pool and embedder per process; the service env is the source. */
function base(): Base {
  if (cached) return cached;
  const cfg = loadConfig(process.cwd(), process.env);
  cached = { cfg, db: createDb(cfg.dsn), embed: createEmbedder(cfg) };
  return cached;
}

function buildDeps(b: Base, cfg: KoshaConfig): Deps {
  const decision = createDecisionDeps(cfg);
  return {
    cfg,
    db: b.db,
    embed: b.embed,
    // decision layer wins when configured; same precedence as the old spread.
    judge: decision.judge ?? createJudge(cfg),
    distill: createDistiller(cfg),
    validate: decision.validate,
    // recallRerank=false disables rerank for recall only; validate/judge stay on.
    rerank: cfg.recallRerank === false ? undefined : decision.rerank,
    recallMinScore: cfg.recallMinScore,
    recallWeights: cfg.recallFusionWeights,
  };
}

/** File-config deps. For consumers that need only db/cfg (sources, users,
 *  directory, profile, graph) — no settings lookup, no per-request work. */
export function koshaDeps(): Deps {
  return buildDeps(base());
}

/** Runtime deps (Phase 7 / D2): dashboard settings (settings table) merged
 *  over file config per call — recall knobs and the judge endpoint take
 *  effect without a restart. One small PK lookup per request; construction
 *  is pure. A pre-migration DB (no settings table) falls back to env. */
export async function runtimeDeps(): Promise<Deps> {
  const b = base();
  let settings: RuntimeSettings = {};
  try {
    settings = await getSettings(b.db);
  } catch {
    // settings table missing: env defaults stand
  }
  return buildDeps(b, mergeRuntimeConfig(b.cfg, settings));
}
```

- [x] **Step 2: Switch the recall/judge consumers**

`web/src/app/api/recall/route.ts` — replace the `koshaDeps` import with `runtimeDeps` and the destructure line with:

```ts
    const { db, embed, rerank, recallMinScore, recallWeights } = await runtimeDeps();
```

`web/src/app/api/remember/route.ts` — replace the import and the remember call's first argument:

```ts
    const result = await remember(
      { ...(await runtimeDeps()), provenance: { ...body.provenance, by: caller.entity } },
      { category: body.category, content: body.content, entity: body.entity ?? caller.entity, kind: body.kind },
    );
```

`web/src/app/api/capture/route.ts` — replace the import and:

```ts
    const deps = await runtimeDeps();
```

`web/src/lib/mcp-tools.ts` — keep the `koshaDeps` import (the profile handler at `{ db } = koshaDeps()` still uses it), add `runtimeDeps` to the import, and change the two handlers:

recall handler — make the existing `safeRecall` callback `async` and swap `koshaDeps()` for `await runtimeDeps()` (the `return text(...)` wrapper stays):

```ts
        return text(
          await safeRecall(async () => {
            const { db, embed, rerank, recallMinScore, recallWeights } = await runtimeDeps();
            return recall({ db, embed, rerank, minScore: recallMinScore, weights: recallWeights }, args);
          }),
        );
```

remember handler:

```ts
        const target = rememberTarget(caller, input.entity);
        const deps = await runtimeDeps();
        const result = await remember(
          { ...deps, provenance: { ...input.provenance, by: target.provenanceBy } },
          { category: input.category, content: input.content, entity: target.entity, kind: input.kind },
        );
```

- [x] **Step 3: Verify**

Run: `npm run typecheck && npm test`
Expected: typechecks clean; all tests green (no existing test mocks `kosha.ts` in a way the refactor breaks — routes tests mock `@/lib/kosha` wholesale, which is unaffected).

- [x] **Step 4: Commit**

```bash
git add web/src/lib/kosha.ts web/src/lib/mcp-tools.ts web/src/app/api/recall/route.ts web/src/app/api/remember/route.ts web/src/app/api/capture/route.ts
git commit -m "feat(web): runtimeDeps — settings merge per request; recall/judge effective immediately (Phase 7 / D2)"
```

---

### Task 11: Sources page (D1)

**Files:**
- Create: `web/src/app/sources/page.tsx`
- Create: `web/src/components/sources-admin.tsx`

- [x] **Step 1: Write the page**

Create `web/src/app/sources/page.tsx`:

```tsx
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Shell } from "@/components/shell";
import { SourcesAdmin } from "@/components/sources-admin";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";
import { listSources } from "@kosha/sources";

export default async function SourcesPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/sources");
  const { db } = koshaDeps();
  const sources = await listSources(db);
  return (
    <Shell user={user}>
      <PageHeader
        title="Sources"
        description="What kosha pulls: adapters, scopes, schedules. Enabled sources run on the worker service; secrets are encrypted via the D0 store."
      />
      <SourcesAdmin initial={sources} />
    </Shell>
  );
}
```

- [x] **Step 2: Write the client component**

Create `web/src/components/sources-admin.tsx`:

```tsx
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SourceRow } from "@kosha/sources";

type ScheduleMode = "on-change" | "cron";

interface GoogleDraft {
  mailboxes: { email: string; entity: string; query: string }[];
  folders: { id: string }[];
  spaces: { name: string }[];
  chatSubject: string;
}

interface Draft {
  adapter: string;
  entity: string;
  secret: string;
  mode: ScheduleMode;
  cron: string;
  google: GoogleDraft;
}

const emptyGoogle: GoogleDraft = { mailboxes: [], folders: [], spaces: [], chatSubject: "" };

function draftFrom(row: SourceRow | null): Draft {
  const config = (row?.config ?? {}) as {
    mailboxes?: { email: string; entity?: string; query?: string }[];
    folders?: { id: string }[];
    spaces?: { name: string }[];
    chatSubject?: string;
  };
  const schedule = (row?.schedule ?? { mode: "on-change" }) as { mode: ScheduleMode; cron?: string };
  return {
    adapter: row?.adapter ?? "google",
    entity: row?.entity ?? "",
    secret: row?.secret ?? "",
    mode: schedule.mode,
    cron: schedule.cron ?? "",
    google: {
      mailboxes: (config.mailboxes ?? []).map((m) => ({ email: m.email, entity: m.entity ?? "", query: m.query ?? "" })),
      folders: (config.folders ?? []).map((f) => ({ id: f.id })),
      spaces: (config.spaces ?? []).map((s) => ({ name: s.name })),
      chatSubject: config.chatSubject ?? "",
    },
  };
}

function scheduleBody(draft: Draft): { mode: ScheduleMode; cron?: string } {
  return draft.mode === "cron" ? { mode: "cron", cron: draft.cron } : { mode: "on-change" };
}

function configBody(draft: Draft): Record<string, unknown> {
  if (draft.adapter !== "google") return {};
  const g = draft.google;
  return {
    mailboxes: g.mailboxes
      .filter((m) => m.email.trim())
      .map((m) => ({
        email: m.email.trim(),
        ...(m.entity.trim() ? { entity: m.entity.trim() } : {}),
        ...(m.query.trim() ? { query: m.query.trim() } : {}),
      })),
    folders: g.folders.filter((f) => f.id.trim()).map((f) => ({ id: f.id.trim() })),
    spaces: g.spaces.filter((s) => s.name.trim()).map((s) => ({ name: s.name.trim() })),
    ...(g.chatSubject.trim() ? { chatSubject: g.chatSubject.trim() } : {}),
  };
}

function Repeat<T>({
  items,
  setItems,
  blank,
  render,
  label,
  addLabel,
}: {
  items: T[];
  setItems: (items: T[]) => void;
  blank: () => T;
  render: (item: T, set: (part: Partial<T>) => void) => React.ReactNode;
  label: string;
  addLabel: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      {items.map((item, i) => (
        <div key={i} className="flex items-center gap-1.5">
          {render(item, (part) => setItems(items.map((it, j) => (j === i ? { ...it, ...part } : it))))}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${label} ${i + 1}`}
            onClick={() => setItems(items.filter((_, j) => j !== i))}
          >
            ✕
          </Button>
        </div>
      ))}
      <Button variant="outline" size="sm" className="self-start" onClick={() => setItems([...items, blank()])}>
        {addLabel}
      </Button>
    </div>
  );
}

function ScheduleFields({ draft, setDraft }: { draft: Draft; setDraft: (d: Draft) => void }) {
  return (
    <div className="flex items-center gap-2">
      <select
        aria-label="Schedule"
        className="h-8 rounded-md border border-input bg-transparent px-2 text-[13px]"
        value={draft.mode}
        onChange={(e) => setDraft({ ...draft, mode: e.target.value as ScheduleMode })}
      >
        <option value="on-change">on-change (every tick)</option>
        <option value="cron">cron</option>
      </select>
      {draft.mode === "cron" && (
        <Input
          aria-label="Cron expression"
          placeholder="0 9 * * 1-5"
          value={draft.cron}
          onChange={(e) => setDraft({ ...draft, cron: e.target.value })}
        />
      )}
    </div>
  );
}

function ConfigFields({ draft, setDraft }: { draft: Draft; setDraft: (d: Draft) => void }) {
  if (draft.adapter !== "google") {
    return <p className="text-[13px] text-muted-foreground">This adapter needs no scope config.</p>;
  }
  const g = draft.google;
  const patch = (part: Partial<GoogleDraft>) => setDraft({ ...draft, google: { ...g, ...part } });
  return (
    <div className="flex flex-col gap-3">
      <Repeat
        label="Mailboxes"
        addLabel="Add mailbox"
        items={g.mailboxes}
        setItems={(mailboxes) => patch({ mailboxes })}
        blank={() => ({ email: "", entity: "", query: "" })}
        render={(m, set) => (
          <>
            <Input aria-label="Mailbox email" placeholder="someone@zosma.ai" value={m.email} onChange={(e) => set({ email: e.target.value })} />
            <Input aria-label="Mailbox entity" placeholder="entity (default: source)" value={m.entity} onChange={(e) => set({ entity: e.target.value })} />
            <Input aria-label="Mailbox query" placeholder="query filter (optional)" value={m.query} onChange={(e) => set({ query: e.target.value })} />
          </>
        )}
      />
      <Repeat
        label="Drive folders"
        addLabel="Add folder"
        items={g.folders}
        setItems={(folders) => patch({ folders })}
        blank={() => ({ id: "" })}
        render={(f, set) => <Input aria-label="Folder id" placeholder="folder id" value={f.id} onChange={(e) => set({ id: e.target.value })} />}
      />
      <Repeat
        label="Chat spaces"
        addLabel="Add space"
        items={g.spaces}
        setItems={(spaces) => patch({ spaces })}
        blank={() => ({ name: "" })}
        render={(s, set) => <Input aria-label="Space name" placeholder="spaces/xxxxxxxx" value={s.name} onChange={(e) => set({ name: e.target.value })} />}
      />
      <Field>
        <FieldLabel>Chat subject (DWD impersonation, optional)</FieldLabel>
        <Input value={g.chatSubject} placeholder="user@zosma.ai" onChange={(e) => patch({ chatSubject: e.target.value })} />
      </Field>
    </div>
  );
}

export function SourcesAdmin({ initial }: { initial: SourceRow[] }) {
  const [sources, setSources] = useState(initial);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(null));
  const [enabled, setEnabled] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft>(() => draftFrom(null));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [secretName, setSecretName] = useState("");
  const [secretValue, setSecretValue] = useState("");

  async function run(url: string, method: string, body: unknown): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const parsed = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(parsed.error ?? `${method} failed: ${response.status}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function refresh(): Promise<void> {
    const response = await fetch("/api/sources");
    if (response.ok) {
      const body = (await response.json()) as { sources: SourceRow[] };
      setSources(body.sources);
    }
  }

  async function toggle(row: SourceRow): Promise<void> {
    await run(`/api/sources/${row.id}`, "PATCH", { enabled: !row.enabled });
    await refresh();
  }

  async function add(): Promise<void> {
    const body: Record<string, unknown> = {
      adapter: draft.adapter,
      entity: draft.entity,
      config: configBody(draft),
      schedule: scheduleBody(draft),
      enabled,
    };
    if (draft.secret.trim()) body.secret = draft.secret.trim();
    await run("/api/sources", "POST", body);
    setDraft(draftFrom(null));
    setEnabled(false);
    await refresh();
  }

  async function saveEdit(row: SourceRow): Promise<void> {
    const body: Record<string, unknown> = {
      config: configBody(editDraft),
      schedule: scheduleBody(editDraft),
    };
    // Empty secret field clears the name; unchanged field keeps it.
    body.secret = editDraft.secret.trim() === (row.secret ?? "") ? undefined : editDraft.secret.trim() || null;
    await run(`/api/sources/${row.id}`, "PATCH", body);
    setEditing(null);
    await refresh();
  }

  async function storeSecret(): Promise<void> {
    await run("/api/secrets", "POST", { name: secretName.trim(), value: secretValue });
    setSecretName("");
    setSecretValue("");
  }

  return (
    <div className="flex flex-col gap-8">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Adapter</TableHead>
            <TableHead>Entity</TableHead>
            <TableHead>Enabled</TableHead>
            <TableHead>Schedule</TableHead>
            <TableHead>Secret</TableHead>
            <TableHead>Last run</TableHead>
            <TableHead aria-label="Actions" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {sources.length === 0 && (
            <TableRow>
              <TableCell colSpan={7} className="text-muted-foreground">
                No sources configured — add one below (or via the CLI).
              </TableCell>
            </TableRow>
          )}
          {sources.map((row) => (
            <TableRow key={row.id}>
              <TableCell>{row.adapter}</TableCell>
              <TableCell>{row.entity}</TableCell>
              <TableCell>
                <Button variant={row.enabled ? "secondary" : "outline"} size="sm" disabled={busy} onClick={() => toggle(row)}>
                  {row.enabled ? "Enabled" : "Disabled"}
                </Button>
              </TableCell>
              <TableCell>
                {row.schedule.mode === "cron" ? `cron: ${row.schedule.cron}` : "on-change"}
              </TableCell>
              <TableCell className="font-mono text-[12px]">{row.secret ?? "—"}</TableCell>
              <TableCell>
                <span className="text-[12px]">{row.last_run_at ? new Date(row.last_run_at).toLocaleString() : "—"}</span>
                {row.last_error && <p className="text-[11px] text-destructive">{row.last_error}</p>}
              </TableCell>
              <TableCell>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setEditing(editing === row.id ? null : row.id);
                    setEditDraft(draftFrom(row));
                  }}
                >
                  {editing === row.id ? "Close" : "Edit"}
                </Button>
              </TableCell>
            </TableRow>
          ))}
          {sources
            .filter((row) => row.id === editing)
            .map((row) => (
              <TableRow key={`${row.id}-edit`}>
                <TableCell colSpan={7}>
                  <div className="flex flex-col gap-3 py-2">
                    <div className="flex items-center gap-3">
                      <ScheduleFields draft={editDraft} setDraft={setEditDraft} />
                      <Field>
                        <FieldLabel>Secret name</FieldLabel>
                        <Input value={editDraft.secret} onChange={(e) => setEditDraft({ ...editDraft, secret: e.target.value })} />
                      </Field>
                    </div>
                    <ConfigFields draft={editDraft} setDraft={setEditDraft} />
                    <div className="flex gap-2">
                      <Button disabled={busy} onClick={() => saveEdit(row)}>
                        Save
                      </Button>
                      <Button variant="outline" disabled={busy} onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>

      <section className="flex flex-col gap-3">
        <h2 className="font-display text-[18px]">Add a source</h2>
        <div className="flex items-center gap-3">
          <Field>
            <FieldLabel>Adapter</FieldLabel>
            <select
              aria-label="Adapter"
              className="h-8 rounded-md border border-input bg-transparent px-2 text-[13px]"
              value={draft.adapter}
              onChange={(e) => setDraft({ ...draft, adapter: e.target.value })}
            >
              <option value="google">google</option>
              <option value="sessions">sessions</option>
            </select>
          </Field>
          <Field>
            <FieldLabel>Entity</FieldLabel>
            <Input value={draft.entity} placeholder="who this source belongs to" onChange={(e) => setDraft({ ...draft, entity: e.target.value })} />
          </Field>
          <Field>
            <FieldLabel>Secret name (optional)</FieldLabel>
            <Input value={draft.secret} placeholder="google-sa" onChange={(e) => setDraft({ ...draft, secret: e.target.value })} />
          </Field>
          <ScheduleFields draft={draft} setDraft={setDraft} />
        </div>
        <ConfigFields draft={draft} setDraft={setDraft} />
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Enable immediately
          </label>
          <Button disabled={busy} onClick={add}>
            Add source
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-display text-[18px]">Store a secret (D0)</h2>
        <p className="text-[13px] text-muted-foreground">
          Encrypted at rest (AES-256-GCM) under the server master key. Reference the name above when adding a source.
          Google service-account keys are validated on store.
        </p>
        <div className="flex items-start gap-3">
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input value={secretName} placeholder="google-sa" onChange={(e) => setSecretName(e.target.value)} />
          </Field>
          <Field className="flex-1">
            <FieldLabel>Value</FieldLabel>
            <textarea
              aria-label="Secret value"
              className="min-h-16 w-full rounded-md border border-input bg-transparent p-2 font-mono text-[12px]"
              value={secretValue}
              onChange={(e) => setSecretValue(e.target.value)}
            />
          </Field>
          <Button disabled={busy || !secretName.trim() || !secretValue.trim()} onClick={storeSecret}>
            Store
          </Button>
        </div>
      </section>

      {error && <p className="text-[13px] text-destructive">{error}</p>}
    </div>
  );
}
```

- [x] **Step 3: Typecheck + build check**

Run: `npm run typecheck`
Expected: clean. (No component tests in this repo's convention — users-admin has none; the API layer is tested.)

- [x] **Step 4: Commit**

```bash
git add web/src/app/sources/ web/src/components/sources-admin.tsx
git commit -m "feat(web): sources config page — enable/scope/schedule/entity mapping + secrets (Phase 7 / D1)"
```

---

### Task 12: Settings page (D2)

**Files:**
- Create: `web/src/app/settings/page.tsx`
- Create: `web/src/components/settings-form.tsx`

- [x] **Step 1: Write the page**

Create `web/src/app/settings/page.tsx`:

```tsx
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Shell } from "@/components/shell";
import { SettingsForm } from "@/components/settings-form";
import { getUser } from "@/lib/session";

export default async function SettingsPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/settings");
  return (
    <Shell user={user}>
      <PageHeader
        title="Settings"
        description="Recall and judge knobs. Overrides live in the database and win over env/file config — effective immediately, no restart. Reverting a field falls back to the env value."
      />
      <SettingsForm />
    </Shell>
  );
}
```

- [x] **Step 2: Write the client component**

Create `web/src/components/settings-form.tsx`:

```tsx
"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";

interface Defaults {
  recallMinScore: number;
  recallFusionWeights: [number, number];
  recallRerank: boolean | null;
  decisionEndpoint: string;
}

interface Form {
  minScore: string;
  weightsVector: string;
  weightsFts: string;
  rerank: "default" | "on" | "off";
  judgeEndpoint: string;
}

export function SettingsForm() {
  const [defaults, setDefaults] = useState<Defaults | null>(null);
  const [form, setForm] = useState<Form>({ minScore: "", weightsVector: "", weightsFts: "", rerank: "default", judgeEndpoint: "" });
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/settings")
      .then(async (response) => {
        const body = (await response.json()) as { defaults?: Defaults; error?: string };
        if (!response.ok) throw new Error(body.error ?? `load failed: ${response.status}`);
        setDefaults(body.defaults!);
        setForm({
          minScore: String(body.settings?.recallMinScore ?? body.defaults!.recallMinScore),
          weightsVector: String(body.settings?.recallFusionWeights?.[0] ?? body.defaults!.recallFusionWeights[0]),
          weightsFts: String(body.settings?.recallFusionWeights?.[1] ?? body.defaults!.recallFusionWeights[1]),
          rerank: body.settings?.recallRerank === true ? "on" : body.settings?.recallRerank === false ? "off" : "default",
          judgeEndpoint: body.settings?.decisionEndpoint ?? body.defaults!.decisionEndpoint,
        });
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, []);

  async function save(): Promise<void> {
    if (!defaults) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const patch: Record<string, unknown> = {};
      const min = form.minScore.trim() === "" ? null : Number(form.minScore);
      patch.recallMinScore = min === null || min === defaults.recallMinScore ? null : min;
      const vector = form.weightsVector.trim() === "" ? null : Number(form.weightsVector);
      const fts = form.weightsFts.trim() === "" ? null : Number(form.weightsFts);
      patch.recallFusionWeights =
        vector === null || fts === null || (vector === defaults.recallFusionWeights[0] && fts === defaults.recallFusionWeights[1])
          ? null
          : [vector, fts];
      patch.recallRerank = form.rerank === "default" ? null : form.rerank === "on";
      patch.decisionEndpoint = form.judgeEndpoint.trim() === defaults.decisionEndpoint ? null : form.judgeEndpoint.trim();
      const response = await fetch("/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `save failed: ${response.status}`);
      setNote("Saved — effective immediately.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  if (!defaults) {
    return <p className="text-[13px] text-muted-foreground">Loading settings…</p>;
  }

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <Field>
        <FieldLabel>Recall minimum score (0–4, default {defaults.recallMinScore})</FieldLabel>
        <Input
          value={form.minScore}
          inputMode="numeric"
          placeholder={String(defaults.recallMinScore)}
          onChange={(e) => setForm({ ...form, minScore: e.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel>Recall fusion weights — vector, fts (default {defaults.recallFusionWeights.join(",")})</FieldLabel>
        <div className="flex items-center gap-2">
          <Input value={form.weightsVector} inputMode="decimal" onChange={(e) => setForm({ ...form, weightsVector: e.target.value })} />
          <Input value={form.weightsFts} inputMode="decimal" onChange={(e) => setForm({ ...form, weightsFts: e.target.value })} />
        </div>
      </Field>
      <Field>
        <FieldLabel>Rerank (inert when the judge endpoint is off)</FieldLabel>
        <select
          aria-label="Rerank"
          className="h-8 rounded-md border border-input bg-transparent px-2 text-[13px]"
          value={form.rerank}
          onChange={(e) => setForm({ ...form, rerank: e.target.value as Form["rerank"] })}
        >
          <option value="default">default (env)</option>
          <option value="on">on</option>
          <option value="off">off</option>
        </select>
      </Field>
      <Field>
        <FieldLabel>Judge (decision) endpoint{defaults.decisionEndpoint ? ` — env: ${defaults.decisionEndpoint}` : " — env: off"}</FieldLabel>
        <Input value={form.judgeEndpoint} placeholder={defaults.decisionEndpoint || "http://<host>:5040/v1"} onChange={(e) => setForm({ ...form, judgeEndpoint: e.target.value })} />
      </Field>
      <div className="flex items-center gap-3">
        <Button disabled={busy} onClick={save}>
          Save
        </Button>
        {note && <span className="text-[13px] text-muted-foreground">{note}</span>}
      </div>
      {error && <p className="text-[13px] text-destructive">{error}</p>}
    </div>
  );
}
```

- [x] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: clean.

- [x] **Step 4: Commit**

```bash
git add web/src/app/settings/ web/src/components/settings-form.tsx
git commit -m "feat(web): recall + judge settings page — DB overrides effective immediately (Phase 7 / D2)"
```

---

### Task 13: Nav + docs

**Files:**
- Modify: `web/src/components/shell.tsx` (nav array)
- Modify: `docs/setup.md`

- [x] **Step 1: Add nav entries**

In `web/src/components/shell.tsx`, in the `nav` array, insert between the People and Connect entries:

```ts
  { href: "/sources", label: "Sources", hint: "What kosha pulls" },
  { href: "/settings", label: "Settings", hint: "Recall and judge knobs" },
```

- [x] **Step 2: Document**

In `docs/setup.md`, after the recall-knobs paragraph (the one ending `…pulls its hits toward the top of the merged ranking.`), add:

```md
### Dashboard config (Phase 7)

Admins (`KOSHA_ADMIN_EMAILS`) configure kosha from the dashboard instead of env files:

- **/sources** — data-source config (D1): enable/disable sources, google scopes
  (mailboxes with per-mailbox entity overrides, Drive folders, Chat spaces, chat
  subject), per-source schedule (`on-change` = every worker tick; `cron` = 5-field
  expression, granularity bounded by `KOSHA_WORKER_INTERVAL_MS`), and D0 secret
  storage (same encryption as `npm run sources -- store-key`).
- **/settings** — recall + judge knobs (D2): `recallMinScore`,
  `recallFusionWeights`, `recallRerank`, decision (judge) endpoint. Overrides live
  in the `settings` table and win over file/env config; the web layer merges them
  per request and the worker per tick — effective immediately, no restart. Empty
  or reverted fields fall back to the env value (`""` endpoint disables the
  decision layer). The endpoint is a base URL that includes `/v1` — `decide()`
  appends `/systemone` (`http://host:5040/v1`, not `…/v1/systemone`).

The worker never migrates; a pre-migration tick falls back to file config.
```

- [x] **Step 3: Verify + commit**

Run: `npm run typecheck && npm test`
Expected: clean/green.

```bash
git add web/src/components/shell.tsx docs/setup.md
git commit -m "docs(web): nav entries + setup.md dashboard-config section (Phase 7)"
```

---

### Task 14: Full green + handoff

**Files:** none.

- [x] **Step 1: Full suite + typecheck**

Run: `npm test && npm run typecheck`
Expected: root vitest + web vitest green (baseline 288 root + 92 web, plus new tests); both typechecks clean.

- [x] **Step 2: Commit the plan's own checkboxes**

Tick this file's checkboxes (`sed -i 's/^- \[ \] /- [x] /'` on this plan file in the worktree) and commit docs-only on the branch:

```bash
sed -i 's/^- \[ \] /- [x] /' docs/superpowers/plans/2026-12-19-kosha-growth-roadmap-phase-7-dashboard-config-uis.md
git add docs/superpowers/plans/2026-12-19-kosha-growth-roadmap-phase-7-dashboard-config-uis.md
git commit -m "docs: tick Phase 7 plan checkboxes"
```

(Phase 6 precedent: the tick commit may also land straight on main after merge — either is fine; keep it docs-only.)

- [x] **Step 3: Push + PR (do NOT merge without Arjun's explicit go-ahead)**

```bash
git push -u origin phase-7-dashboard-config-uis
gh pr create --repo zosmaai/kosha --title "Phase 7: Dashboard config UIs (D1 + D2)" --body "<summary: files, test counts, ticket refs ZOS-385/ZOS-386>"
```

- [x] **Step 4: After review rounds fix Critical/Important findings, then merge on go-ahead**

Merge commit convention: `gh pr merge N --merge`, then `git pull --ff-only` on the main checkout.

- [x] **Step 5: Close out (do NOT skip)**

Mark ZOS-385 and ZOS-386 **Done** in Linear with a comment citing the merge commit + test counts. They were moved to In Progress at plan time; the milestone flips to done/100 automatically once both children close.

---

## Manual verification (after deploy, not unit-testable)

1. `npm run migrate` (app env) — settings table + sources.schedule exist.
2. Dashboard → Sources: store a google SA secret; add a google source with one test mailbox + narrow `query`; enable; wait one tick; the row's Last run updates, no `last_error`; a fact from the mail recalls with `derives-from` provenance.
3. Set the source's schedule to `cron` with an expression that matches rarely; confirm subsequent ticks skip it (Last run stops advancing) until a matching minute.
4. Dashboard → Settings: raise `recallMinScore` to 4; a previously-returning noisy query now returns fewer results; revert → previous behavior. Set judge endpoint to `""` → rerank goes inert (fallback validator still gates writes).
5. `curl` the APIs with a non-admin account → 403 on PUT /api/settings, POST /api/secrets, POST/PATCH /api/sources.

## Out of scope (deliberate)

- Backup settings (Phase 8 / E1 — consumes D0).
- Per-user Google OAuth; sender-domain filtering (Phase 6 exclusions).
- Source delete (C2 built no DELETE; disable is the lifecycle).
- CLI `--schedule` flag (UI is primary; CLI stays the local-admin fallback).
- Judge model as a knob; judge credential storage (no auth-supporting endpoint in v1 — see Documented exclusions).