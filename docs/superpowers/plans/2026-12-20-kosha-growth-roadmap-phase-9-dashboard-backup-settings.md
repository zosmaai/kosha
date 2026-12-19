# Kosha Growth Roadmap — Phase 9: Dashboard backup settings (E2) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dashboard-managed backups: schedule + retention + destination settings, backup list, and a restore-to-any-point picker that drives the Phase 8 sidecar — with the full backup drill (including dashboard-driven legs) running on a GitHub-hosted runner as the Done criterion.

**Architecture:** Config lives in the existing `settings` table (rows `backup.schedule`, `backup.retention`; env stays the default — same rule as D2). The **sidecar** owns scheduling: a 60s loop reads the schedule row (reusing `src/schedule.ts` cron matching) and fires the same push path as `POST /backups`, so backups keep running when the dashboard is down. The web layer adds admin-gated `/api/backup*` routes that proxy the sidecar over the compose network (new `KOSHA_BACKUP_API_TOKEN` env on the app service) and a `/backup` page. Auth is `requireAgent` (upload-token bearer **or** session cookie) + `isAdmin` — the CI drill authenticates with a seeded upload token, no new auth code. The dashboard never destroys live data (locked decision): restore only stages; starting `db-restore` + cutover stay manual runbook.

**Tech Stack:** TypeScript (ESM, Node ≥ 24), `node:http` sidecar, Next.js App Router (web), vitest, Docker Compose, GitHub Actions (ubuntu-latest), WAL-G v3.0.10, Postgres 18.

**Roadmap:** `docs/superpowers/roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md` §Phase 9 — **E2 portion only**.

**Phase:** Phase 9 / E2: Dashboard backup settings. Ticket ZOS-388 (parent ZOS-395). E3 (ZOS-389 export/import + append-only) depends on E2 and stays Backlog — **do not combine**.

---

## Requirements (from tickets + roadmap — do not re-derive)

- **ZOS-388 (E2):** "Schedule, destination, retention, backup list, restore-to-any-point picker (triggers the sidecar restore above). *Done = drill driven from the dashboard UI passes. Drill runs on a GitHub-hosted runner (needs Docker, not tailnet).*"
- **Roadmap §E2:** dashboard backup settings; restore-to-any-point picker drives the E1 sidecar restore; CI drill on a GitHub-hosted runner.
- **Locked decisions (ZOS-395 rev 7):** sidecar isolation; whole-cluster restore is the product; `db-restore` on its own compose-declared port; DR exception = offline master key + destination blob; **dashboard never destroys live data** (cutover is a manual runbook; in-place PITR runbook-only).
- **E1 handoff (Phase 8 plan, "Documented exclusions" #1):** "No scheduled backups in E1… scheduling lands with the Phase 9 dashboard (E2). Retention still applies on every manual backup."
- **Phase boundary health:** additive — new settings rows, new web routes/page, new CI workflow, sidecar loop; existing env keys keep working (all new keys default to safe/off values); the `db` service, images, and volumes are unchanged; tests green.

## Decisions locked here (the handoff's open questions, resolved)

1. **Scheduling: in-sidecar loop, not app-side.** The sidecar already owns wal-g, the read-only PGDATA mount (backup-push runs there), and a D0-capable `KOSHA_DSN`. A 60s loop reading the schedule row keeps backups running when the dashboard/worker is down; an app-side scheduler would add a web dependency and a cross-container trigger flow for zero benefit. Restart semantics follow the source-scheduler precedent: a schedule present at the first tick fires immediately (one extra base backup; retention prunes it). A schedule written after startup anchors at the moment the loop first sees it — it fires at the next matching minute, never immediately.
2. **Config storage: `settings` table rows, no migration.** `backup.schedule` (5-field cron string; absent = scheduling off) and `backup.retention` (integer 1..3650; absent = `KOSHA_BACKUP_RETAIN_FULL` env, default 7). The table is generic key/value jsonb (D2 uses it the same way). Stale/invalid rows are dropped, never fatal — same rule as `src/settings.ts`.
3. **Retention semantics:** the row overrides the env default on **every** push (manual + scheduled). Prune stays `wal-g delete retain FULL <n> --confirm` after a successful push (E1 exclusion #6 continues — no incremental retain, no bucket lifecycle). The restore picker lists whatever retention keeps; targets older than the retained set are gone — documented in docs/backup.md.
4. **Dashboard → sidecar path:** server-side `fetch` from the app container over the compose network (`KOSHA_BACKUP_API_URL`, default `http://backup:8793`), bearer `KOSHA_BACKUP_API_TOKEN` (new app-service env; empty = routes answer 503, never crash). The sidecar keeps no published port (E1 exclusion #7).
5. **Auth:** `requireAgent` (bearer upload token, then session cookie) + `isAdmin`. The dashboard UI uses the cookie; the CI drill seeds a user + `agent_tokens` row via the existing `add-user` CLI + one psql INSERT and uses the bearer path. No new auth code, no drill backdoor.
6. **CI drill runner:** GitHub-hosted `ubuntu-latest` (Docker preinstalled, no tailnet, **no repo secrets** — every env value is a dummy for an ephemeral stack). Triggers mirror bench.yml: push-to-main + workflow_dispatch. A pull_request trigger would be safe here (no self-hosted runner, no credentials) but is kept out to match the house pattern.
7. **Drill:** extend `scripts/backup-drill.sh` — the full-restore leg stays sidecar-direct (E1 surface), the **PITR leg is re-routed through the dashboard API**, plus a settings leg (PUT/GET `/api/backup`) and an on-demand backup through `POST /api/backup`. The workflow runs the extended script on GH-hosted.

## Documented exclusions (decided here, with reasons — not gaps)

1. **No export/import (E3 / ZOS-389).** Separate plan; depends on E2.
2. **No cutover automation, no in-place restore.** The dashboard stages only; `db-restore` startup (`docker compose up -d db-restore`) and cutover are manual runbook steps (docs/backup.md §Cutover). Locked decision.
3. **No per-backup delete from the UI.** Retention prune is automatic; manual deletion is a runbook/CLI action (`wal-g delete`). The picker lists what exists.
4. **No destination secret display.** The UI shows stored/not-stored only; writing replaces the blob. Secrets are write-only by design (D0).
5. **No timeline tracking** (single-timeline assumption from E1 continues).
6. **No sidecar auth changes.** The control API keeps its env bearer token; the dashboard is just another compose-network client.
7. **No worker involvement.** The worker schedules sources, not backups; E2 touches app/backup services only.

## File Structure

**Root (create):**
| File | Responsibility |
|---|---|
| `src/backup/config.ts` | `backup.schedule` / `backup.retention` settings rows: parse/validate, read (stale rows dropped), write (null deletes) |
| `tests/backup-config.test.ts` | Unit coverage for the above |
| `web/src/lib/backup-sidecar.ts` | Server-side client for the sidecar control API (ok/status/body; unreachable = status 0, never throws) |
| `web/src/app/api/backup/route.ts` | GET config+list (degrades), PUT schedule/retention/destination (admin), POST backup-now (admin) |
| `web/src/app/api/backup/routes.test.ts` | Route coverage (auth, validation, proxy, degradation) |
| `web/src/app/api/backup/restore/route.ts` | POST restore-to-target (admin) → sidecar `/restore`; stages only, runbook note |
| `web/src/app/api/backup/restore/routes.test.ts` | Route coverage |
| `web/src/app/backup/page.tsx` | `/backup` page (Shell + PageHeader, mirrors settings page) |
| `web/src/components/backup-admin.tsx` | Client UI: settings form, backup list, restore picker |
| `.github/workflows/backup-drill.yml` | GH-hosted drill run (Done criterion) |

**Root (modify):**
| File | Change |
|---|---|
| `src/backup/api.ts` | Extract `runBackupPush` (shared push+prune, retention row override), add `backupDue` + `startBackupScheduler`, wire into main guard |
| `tests/backup-api.test.ts` | + scheduler/retention/backupDue coverage |
| `docker-compose.yml` | app service: `KOSHA_BACKUP_API_TOKEN`, `KOSHA_BACKUP_API_URL` env |
| `web/src/components/shell.tsx` | nav: Backup entry |
| `scripts/backup-drill.sh` | dashboard-auth seeding, settings leg, PITR leg via dashboard API |
| `docs/backup.md` | §Dashboard (E2): config rows, UI, CI drill; env list update |
| `CONTEXT.md` | Backup section: config rows, app env, routes, page, workflow |

---

### Task 1: Worktree + branch

**Files:** none (git only).

- [ ] **Step 1: Commit the plan doc on main, then create the Phase 9 worktree off main**

The plan doc is untracked on main; commit it first so the worktree (checked out from
main) contains it. If the worktree already exists, skip `git worktree add` and copy the
plan doc into it.

```bash
cd /home/arjun/code/pi-packages/kosha
git add docs/superpowers/plans/2026-12-20-kosha-growth-roadmap-phase-9-dashboard-backup-settings.md
git commit -m "docs: phase 9 dashboard backup settings implementation plan"
git worktree add ../kosha-phase-9-dashboard-backup-settings -b phase-9-dashboard-backup-settings main
cd ../kosha-phase-9-dashboard-backup-settings
# If the worktree already existed:
cp ../kosha/docs/superpowers/plans/2026-12-20-kosha-growth-roadmap-phase-9-dashboard-backup-settings.md \
   docs/superpowers/plans/
```

Expected: worktree listed at `/home/arjun/code/pi-packages/kosha-phase-9-dashboard-backup-settings`, branch `phase-9-dashboard-backup-settings`.

- [ ] **Step 2: Verify baseline green**

Run: `npm test && npm run typecheck`
Expected: root vitest + web vitest green (baseline: **348** root tests, **105** web tests); both typechecks clean. Record the actual counts — Task 9 compares against baseline + new tests.

---

### Task 2: Backup config module (`src/backup/config.ts`)

**Files:**
- Create: `src/backup/config.ts`
- Test: `tests/backup-config.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/backup-config.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { getBackupConfig, parseBackupRetention, parseBackupSchedule, setBackupConfig } from "../src/backup/config";
import { FakeDb } from "./fakes";

describe("parseBackupSchedule", () => {
  it("normalizes a valid 5-field cron", () => {
    expect(parseBackupSchedule("  0   3 * * 1 ")).toBe("0 3 * * 1");
  });
  it("passes null/undefined through (delete the row)", () => {
    expect(parseBackupSchedule(null)).toBeNull();
    expect(parseBackupSchedule(undefined)).toBeNull();
  });
  it("rejects non-strings and invalid cron", () => {
    expect(() => parseBackupSchedule("daily")).toThrow(/5-field cron/);
    expect(() => parseBackupSchedule("0 3 * *")).toThrow(/5-field cron/);
    expect(() => parseBackupSchedule(7)).toThrow(/5-field cron/);
  });
});

describe("parseBackupRetention", () => {
  it("accepts integers 1..3650", () => {
    expect(parseBackupRetention(7)).toBe(7);
    expect(parseBackupRetention(1)).toBe(1);
    expect(parseBackupRetention(3650)).toBe(3650);
  });
  it("passes null through (delete the row)", () => {
    expect(parseBackupRetention(null)).toBeNull();
  });
  it("rejects out-of-range, fractional, and non-numbers", () => {
    expect(() => parseBackupRetention(0)).toThrow(/integer between 1 and 3650/);
    expect(() => parseBackupRetention(3651)).toThrow(/integer between 1 and 3650/);
    expect(() => parseBackupRetention(1.5)).toThrow(/integer between 1 and 3650/);
    expect(() => parseBackupRetention("7")).toThrow(/integer between 1 and 3650/);
  });
});

describe("getBackupConfig", () => {
  it("reads both rows", async () => {
    const db = new FakeDb((sql) =>
      sql.includes("FROM settings")
        ? [
            { key: "backup.schedule", value: "0 4 * * *" },
            { key: "backup.retention", value: 3 },
          ]
        : [],
    );
    expect(await getBackupConfig(db)).toEqual({ schedule: "0 4 * * *", retention: 3 });
  });
  it("drops a stale/invalid row — env default stands", async () => {
    const db = new FakeDb((sql) =>
      sql.includes("FROM settings") ? [{ key: "backup.retention", value: "lots" }] : [],
    );
    expect(await getBackupConfig(db)).toEqual({});
  });
  it("no rows = empty config", async () => {
    expect(await getBackupConfig(new FakeDb())).toEqual({});
  });
});

describe("setBackupConfig", () => {
  it("upserts rows and deletes on null", async () => {
    const db = new FakeDb();
    await setBackupConfig(db, { schedule: "0 4 * * *", retention: null });
    const upsert = db.calls.find((c) => c.sql.includes("INSERT INTO settings"));
    expect(upsert?.params).toEqual(["backup.schedule", '"0 4 * * *"']);
    const del = db.calls.find((c) => c.sql.includes("DELETE FROM settings"));
    expect(del?.params).toEqual(["backup.retention"]);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/backup-config.test.ts`
Expected: FAIL — `Failed to load ... ../src/backup/config` (module does not exist).

- [ ] **Step 3: Write the minimal implementation**

Create `src/backup/config.ts`:

```typescript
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

const ROW_TO_KEY = new Map(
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
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/backup-config.test.ts && npm run typecheck`
Expected: 10 tests PASS; typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add src/backup/config.ts tests/backup-config.test.ts
git commit -m "feat(backup): settings rows for backup schedule + retention (Phase 9 / E2, ZOS-388)"
```

---

### Task 3: Sidecar — shared push, retention override, scheduler loop

**Files:**
- Modify: `src/backup/api.ts`
- Test: `tests/backup-api.test.ts` (append; existing tests must stay green — the extracted push path is call-for-call identical)

- [ ] **Step 1: Write the failing tests**

Append to `tests/backup-api.test.ts`. Extend the two import lines at the top — add the new sidecar exports, and add `vi` to the vitest import (root vitest does not enable globals; the scheduler tests below call `vi.useFakeTimers`):

```typescript
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backupDue, createApiServer, parseRestoreBody, startBackupScheduler, walSpawnEnv, type ApiDeps } from "../src/backup/api";
```

Append the new describe blocks at the end of the file:

```typescript
describe("scheduled backups + retention override (Phase 9 / E2)", () => {
  // Local-time constructors: cronMatchesWindow compares local fields.
  it("backupDue: first tick fires; then only on a matching minute", () => {
    expect(backupDue("0 4 * * *", null, new Date(2026, 11, 20, 3, 59))).toBe(true);
    expect(backupDue("0 4 * * *", new Date(2026, 11, 20, 3, 59), new Date(2026, 11, 20, 4, 0, 30))).toBe(true);
    expect(backupDue("0 4 * * *", new Date(2026, 11, 20, 3, 0), new Date(2026, 11, 20, 3, 30))).toBe(false);
  });

  it("POST /backups prunes with the backup.retention row, not the env default", async () => {
    await new Promise<void>((r) => server.close(() => r())); // close the beforeEach server first
    server = createApiServer(
      deps({
        db: new FakeDb((sql) =>
          sql.includes("FROM secrets")
            ? [{ blob: BLOB }]
            : sql.includes("FROM settings")
              ? [{ key: "backup.retention", value: 3 }]
              : [],
        ),
      }),
    );
    await new Promise<void>((r) => server.listen(0, r));
    const addr = server.address();
    const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const res = await fetch(`${url}/backups`, { method: "POST", headers: { authorization: "Bearer test-token" } });
    expect(res.status).toBe(200);
    const prune = calls.find((a) => a[0] === "delete");
    expect(prune).toEqual(["delete", "retain", "FULL", "3", "--confirm"]);
  });

  it("POST /backups falls back to the env default on a stale row", async () => {
    await new Promise<void>((r) => server.close(() => r())); // close the beforeEach server first
    server = createApiServer(
      deps({
        db: new FakeDb((sql) =>
          sql.includes("FROM secrets")
            ? [{ blob: BLOB }]
            : sql.includes("FROM settings")
              ? [{ key: "backup.retention", value: "lots" }]
              : [],
        ),
      }),
    );
    await new Promise<void>((r) => server.listen(0, r));
    const addr = server.address();
    const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const res = await fetch(`${url}/backups`, { method: "POST", headers: { authorization: "Bearer test-token" } });
    expect(res.status).toBe(200);
    const prune = calls.find((a) => a[0] === "delete");
    expect(prune).toEqual(["delete", "retain", "FULL", "7", "--confirm"]);
  });

  it("startBackupScheduler fires once when due, then not again", async () => {
    vi.useFakeTimers();
    try {
      let now = new Date(2026, 11, 20, 3, 59, 0);
      const db = new FakeDb((sql) =>
        sql.includes("FROM secrets")
          ? [{ blob: BLOB }]
          : sql.includes("FROM settings")
            ? [{ key: "backup.schedule", value: "0 4 * * *" }]
            : [],
      );
      const d = deps({ db });
      const stop = startBackupScheduler(d, { intervalMs: 60_000, now: () => now });
      now = new Date(2026, 11, 20, 4, 0, 0);
      await vi.advanceTimersByTimeAsync(60_000); // tick at 04:00: cursor null -> fires
      now = new Date(2026, 11, 20, 4, 1, 0);
      await vi.advanceTimersByTimeAsync(60_000); // tick at 04:01: (04:00, 04:01] -> no match
      stop();
      expect(calls.filter((a) => a[0] === "backup-push")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("startBackupScheduler anchors a schedule written after startup — no immediate fire", async () => {
    vi.useFakeTimers();
    try {
      let now = new Date(2026, 11, 20, 3, 59, 0);
      let schedule: string | null = null; // written by the admin mid-run
      const db = new FakeDb((sql) =>
        sql.includes("FROM secrets")
          ? [{ blob: BLOB }]
          : sql.includes("FROM settings")
            ? (schedule === null ? [] : [{ key: "backup.schedule", value: schedule }])
            : [],
      );
      const d = deps({ db });
      const stop = startBackupScheduler(d, { intervalMs: 60_000, now: () => now });
      await vi.advanceTimersByTimeAsync(60_000); // tick at 03:59: no schedule row -> nothing
      schedule = "* * * * *"; // admin writes the schedule after startup
      now = new Date(2026, 11, 20, 3, 59, 30);
      await vi.advanceTimersByTimeAsync(60_000); // tick at 03:59:30: anchored -> no immediate fire
      expect(calls.filter((a) => a[0] === "backup-push")).toHaveLength(0);
      now = new Date(2026, 11, 20, 4, 0, 0);
      await vi.advanceTimersByTimeAsync(60_000); // tick at 04:00: (03:59:30, 04:00] -> 04:00 matches
      expect(calls.filter((a) => a[0] === "backup-push")).toHaveLength(1);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("startBackupScheduler never fires without a schedule row", async () => {
    vi.useFakeTimers();
    try {
      const d = deps(); // default FakeDb: settings query returns []
      const stop = startBackupScheduler(d, { intervalMs: 60_000 });
      await vi.advanceTimersByTimeAsync(180_000);
      stop();
      expect(calls.filter((a) => a[0] === "backup-push")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("startBackupScheduler skips a tick while a push is in flight", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    try {
      let now = new Date(2026, 11, 20, 3, 59, 0);
      const db = new FakeDb((sql) =>
        sql.includes("FROM secrets")
          ? [{ blob: BLOB }]
          : sql.includes("FROM settings")
            ? [{ key: "backup.schedule", value: "* * * * *" }]
            : [],
      );
      let pushes = 0;
      const d = deps({
        db,
        run: async (args) => {
          if (args[0] === "backup-push") {
            pushes += 1;
            await gate;
          }
          return "";
        },
      });
      const stop = startBackupScheduler(d, { intervalMs: 60_000, now: () => now });
      await vi.advanceTimersByTimeAsync(60_000); // tick 1: fires, awaits gate
      now = new Date(2026, 11, 20, 4, 0, 0);
      await vi.advanceTimersByTimeAsync(60_000); // tick 2: in flight -> skipped
      expect(pushes).toBe(1);
      release();
      await vi.advanceTimersByTimeAsync(0);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
```

Note: `deps()` and the module-level `server`/`base`/`calls` already exist in this file. The two POST tests rebind `server` using the house pattern (close the `beforeEach` server first, then `listen(0)` and use a local `url`) — see the existing "retainError" and "restore body" tests at the bottom of the file for the exact shape. The scheduler tests never touch the server.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/backup-api.test.ts`
Expected: FAIL — `backupDue`/`startBackupScheduler` are not exported.

- [ ] **Step 3: Refactor `src/backup/api.ts` — shared push + scheduler**

Add imports at the top of `src/backup/api.ts`:

```typescript
import { cronMatchesWindow } from "../schedule";
import { getBackupConfig } from "./config";
```

Replace the whole `POST /backups` block inside `createApiServer`:

```typescript
      if (req.method === "POST" && path === "/backups") {
        const env = await resolveDestination(deps);
        // backup-push runs as kosha_replicator: PG* come from the compose env
        // (migrate.ts grants pg_backup_start/stop + pg_switch_wal to the role),
        // and the destination env (WALG_*/AWS_*) must be merged in too, or
        // wal-g has no storage configured.
        await deps.run(["backup-push", deps.pgdata], { ...env, PGDATA: deps.pgdata });
        if (deps.retainFull > 0) {
          try {
            await deps.run(["delete", "retain", "FULL", String(deps.retainFull), "--confirm"], env);
          } catch (err) {
            // The push already succeeded: 502-ing here would make the caller
            // retry and duplicate the base backup. Report, don't fail.
            deps.log(`retain failed: ${(err as Error).message}`);
            return send(200, { ok: true, retainError: (err as Error).message });
          }
        }
        return send(200, { ok: true });
      }
```

with a call to the new shared function:

```typescript
      if (req.method === "POST" && path === "/backups") {
        return send(200, await runBackupPush(deps));
      }
```

Add above `createApiServer` (after `resolveDestination`):

```typescript
/** Serializes the two push callers: a manual POST /backups and a due
 *  scheduler tick must not run two base backups concurrently. */
let pushLock: Promise<void> = Promise.resolve();

/** One backup push + retention prune, shared by POST /backups and the
 *  scheduler loop (Phase 9 / E2). Concurrent callers serialize on pushLock.
 *  Effective retention: the `backup.retention` settings row, else the
 *  KOSHA_BACKUP_RETAIN_FULL env default (deps.retainFull). A settings read
 *  failure never fails the backup — env default stands. */
export async function runBackupPush(deps: ApiDeps): Promise<{ ok: true; retainError?: string }> {
  const held = pushLock;
  let release!: () => void;
  pushLock = new Promise<void>((r) => (release = r));
  await held;
  try {
    return await runBackupPushOnce(deps);
  } finally {
    release();
  }
}

async function runBackupPushOnce(deps: ApiDeps): Promise<{ ok: true; retainError?: string }> {
  const env = await resolveDestination(deps);
  // backup-push runs as kosha_replicator: PG* come from the compose env
  // (migrate.ts grants pg_backup_start/stop + pg_switch_wal to the role),
  // and the destination env (WALG_*/AWS_*) must be merged in too, or
  // wal-g has no storage configured.
  await deps.run(["backup-push", deps.pgdata], { ...env, PGDATA: deps.pgdata });
  let retention = deps.retainFull;
  try {
    const cfg = await getBackupConfig(deps.db);
    if (cfg.retention !== undefined) retention = cfg.retention;
  } catch {
    // settings read failed: env default stands
  }
  if (retention > 0) {
    try {
      await deps.run(["delete", "retain", "FULL", String(retention), "--confirm"], env);
    } catch (err) {
      // The push already succeeded: 502-ing here would make the caller
      // retry and duplicate the base backup. Report, don't fail.
      deps.log(`retain failed: ${(err as Error).message}`);
      return { ok: true, retainError: (err as Error).message };
    }
  }
  return { ok: true };
}

/** True when a scheduled backup is due: a null cursor fires (the scheduler
 *  leaves it null only for a schedule present at the first tick), then only
 *  when a cron minute falls in (lastRun, now]. */
export function backupDue(expr: string, lastRun: Date | null, now: Date): boolean {
  if (lastRun === null) return true;
  return cronMatchesWindow(expr, lastRun, now);
}

/** Scheduled-backup loop (Phase 9 / E2): every `intervalMs` (default 60s),
 *  fire runBackupPush when the configured cron has a matching minute since
 *  the last run. A schedule present at the first tick fires immediately
 *  (Decision 1 — one extra base backup, retention prunes it); a schedule
 *  written after startup anchors at the moment the loop first sees it, so it
 *  fires at the next matching minute, never immediately. The cursor is
 *  in-memory: a sidecar restart costs at most one missed/extra window (the
 *  WAL keepalive keeps shipping regardless — cadence wobble is not data
 *  loss). Concurrent pushes are skipped, not queued; runBackupPush also
 *  serializes a manual POST /backups against a due tick. Returns a stop fn. */
export function startBackupScheduler(
  deps: ApiDeps,
  opts: { intervalMs?: number; now?: () => Date; log?: (line: string) => void } = {},
): () => void {
  const intervalMs = opts.intervalMs ?? 60_000;
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? deps.log;
  let lastRun: Date | null = null;
  let lastExpr: string | null = null; // expr seen on the previous tick (null = none)
  let firstTick = true;
  let inFlight = false;
  const tick = async (): Promise<void> => {
    if (inFlight) return;
    let expr: string | null;
    try {
      expr = (await getBackupConfig(deps.db)).schedule ?? null;
    } catch (err) {
      log(`schedule read failed: ${(err as Error).message}`);
      return;
    }
    const nowAt = now();
    if (!expr) {
      // absent/off: reset the cursor so a later re-add anchors fresh
      lastExpr = null;
      lastRun = null;
      firstTick = false;
      return;
    }
    if (firstTick) {
      // present at startup: fire now (Decision 1); lastRun stays null until
      // the push succeeds, so a failed first push retries next tick
      firstTick = false;
      lastExpr = expr;
    } else if (lastExpr !== expr) {
      // appeared or changed after startup: anchor at the moment it is seen —
      // the next matching minute fires, not this tick
      lastExpr = expr;
      lastRun = nowAt;
    }
    if (!backupDue(expr, lastRun, nowAt)) return;
    inFlight = true;
    try {
      await runBackupPush(deps);
      lastRun = nowAt;
      log("scheduled backup pushed");
    } catch (err) {
      log(`scheduled backup failed: ${(err as Error).message}`);
    } finally {
      inFlight = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  return () => clearInterval(timer);
}
```

Wire into the main guard — after the `keepalive` setInterval block:

```typescript
  const stopScheduler = startBackupScheduler(deps);
```

and in `shutdown`, before `server.close()`:

```typescript
    stopScheduler();
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/backup-api.test.ts tests/backup-config.test.ts && npm run typecheck`
Expected: all green (backup-api: 11 existing + 7 new = 18); typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add src/backup/api.ts tests/backup-api.test.ts
git commit -m "feat(backup): sidecar scheduler loop + retention row override (Phase 9 / E2, ZOS-388)"
```

---

### Task 4: Compose env + sidecar client lib + `/api/backup` route

**Files:**
- Modify: `docker-compose.yml` (app service env only)
- Create: `web/src/lib/backup-sidecar.ts`
- Create: `web/src/app/api/backup/route.ts`
- Test: `web/src/app/api/backup/routes.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `web/src/app/api/backup/routes.test.ts`:

```typescript
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST, PUT } from "./route";
import { requireAgent } from "@/lib/agent-auth";
import { sidecarConfigured, sidecarRequest } from "@/lib/backup-sidecar";
import { getSecret, loadSecretsKey, setSecret } from "@kosha/secrets";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/agent-auth", () => ({ requireAgent: vi.fn() }));
vi.mock("@/lib/kosha", () => ({ koshaDeps: vi.fn(() => ({ db: fakeDb, cfg: {} })) }));
vi.mock("@/lib/backup-sidecar", () => ({ sidecarConfigured: vi.fn(), sidecarRequest: vi.fn() }));
vi.mock("@kosha/secrets", () => ({ getSecret: vi.fn(), loadSecretsKey: vi.fn(), setSecret: vi.fn() }));

const dbCalls: { sql: string; params?: unknown[] }[] = [];
const fakeDb = {
  query: async (sql: string, params?: unknown[]) => {
    dbCalls.push({ sql, params });
    return [] as unknown[];
  },
  transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(fakeDb),
  close: async () => {},
};

const agent = { entity: "drill", email: "drill@kosha.local", viaToken: true };
const put = (body: unknown) =>
  new Request("http://localhost/api/backup", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("backup API (Phase 9 / E2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbCalls.length = 0;
    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(requireAgent).mockResolvedValue(agent);
    vi.mocked(loadSecretsKey).mockReturnValue(Buffer.from("a".repeat(64), "hex"));
    vi.mocked(getSecret).mockResolvedValue(undefined);
    vi.mocked(sidecarConfigured).mockReturnValue(true);
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: true, status: 200, body: [] });
  });

  it("GET rejects anonymous callers", async () => {
    vi.mocked(requireAgent).mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it("GET returns config, destination flag, and the sidecar list", async () => {
    vi.mocked(getSecret).mockResolvedValue("blob");
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: true, status: 200, body: [{ backup_name: "base_x" }] });
    const body = (await (await GET()).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ schedule: null, retention: null, destinationSet: true });
    expect(body.backups).toEqual([{ backup_name: "base_x" }]);
  });

  it("GET reports destinationSet false when no destination row exists", async () => {
    vi.mocked(getSecret).mockResolvedValue(undefined); // getSecret never returns null
    const body = (await (await GET()).json()) as Record<string, unknown>;
    expect(body.destinationSet).toBe(false);
  });

  it("GET degrades when the sidecar is unreachable — settings stay readable", async () => {
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: false, status: 0, body: null });
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.backups).toBeNull();
    expect(body.backupsError).toBe("sidecar unreachable");
  });

  it("GET reports destinationSet null when the secrets key is unset", async () => {
    vi.mocked(loadSecretsKey).mockImplementation(() => {
      throw new Error("KOSHA_SECRETS_KEY missing");
    });
    const body = (await (await GET()).json()) as Record<string, unknown>;
    expect(body.destinationSet).toBeNull();
  });

  it("PUT rejects non-admins with 403 when the allowlist is set", async () => {
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    const res = await PUT(put({ retention: 3 }));
    expect(res.status).toBe(403);
  });

  it("PUT rejects a bad cron with 400", async () => {
    const res = await PUT(put({ schedule: "daily" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("5-field cron") });
  });

  it("PUT rejects a bad retention with 400", async () => {
    expect((await PUT(put({ retention: 0 }))).status).toBe(400);
    expect((await PUT(put({ retention: 1.5 }))).status).toBe(400);
  });

  it("PUT rejects a malformed destination with 400", async () => {
    const res = await PUT(put({ destination: "not json" }));
    expect(res.status).toBe(400);
  });

  it("PUT rejects a malformed JSON body with 400", async () => {
    const res = await PUT(
      new Request("http://localhost/api/backup", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
    );
    expect(res.status).toBe(400);
  });

  it("admins save schedule + retention + destination", async () => {
    const res = await PUT(put({ schedule: "0 4 * * *", retention: 3, destination: '{"type":"file","prefix":"/backups/kosha"}' }));
    expect(res.status).toBe(200);
    const inserts = dbCalls.filter((c) => c.sql.includes("INSERT INTO settings"));
    expect(inserts.map((c) => c.params?.[0])).toEqual(["backup.schedule", "backup.retention"]);
    expect(vi.mocked(setSecret)).toHaveBeenCalledWith(
      fakeDb,
      expect.any(Buffer),
      "backup.destination",
      '{"type":"file","prefix":"/backups/kosha"}',
    );
  });

  it("PUT schedule null deletes the row", async () => {
    await PUT(put({ schedule: null }));
    const del = dbCalls.find((c) => c.sql.includes("DELETE FROM settings"));
    expect(del?.params).toEqual(["backup.schedule"]);
  });

  it("POST triggers a backup through the sidecar", async () => {
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: true, status: 200, body: { ok: true } });
    const res = await POST();
    expect(res.status).toBe(200);
    expect(sidecarRequest).toHaveBeenCalledWith("POST", "/backups");
  });

  it("POST answers 503 when the sidecar token is unset", async () => {
    vi.mocked(sidecarConfigured).mockReturnValue(false);
    expect((await POST()).status).toBe(503);
  });

  it("POST forwards a sidecar failure status", async () => {
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: false, status: 502, body: { error: "wal-g push exited 1" } });
    const res = await POST();
    expect(res.status).toBe(502);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -w web -- src/app/api/backup`
Expected: FAIL — module `./route` / `@/lib/backup-sidecar` not found.

- [ ] **Step 3: Add the app-service env to `docker-compose.yml`**

In the `app` service `environment:` block, after `KOSHA_DECISION_TIMEOUT_MS: ${KOSHA_DECISION_TIMEOUT_MS:-}`:

```yaml
      # Dashboard → sidecar control API (Phase 9 / E2): empty token = backup
      # routes answer 503 instead of calling. Compose-network only.
      KOSHA_BACKUP_API_TOKEN: ${KOSHA_BACKUP_API_TOKEN:-}
      KOSHA_BACKUP_API_URL: ${KOSHA_BACKUP_API_URL:-http://backup:8793}
```

- [ ] **Step 4: Write the sidecar client lib**

Create `web/src/lib/backup-sidecar.ts`:

```typescript
/** Server-side client for the backup sidecar control API (Phase 9 / E2).
 *  Compose-network only; the sidecar has no published port. Failures come
 *  back as ok:false (status 0 = unreachable) — routes map them, they never
 *  throw into the Next error page. */
export interface SidecarResult<T> {
  ok: boolean;
  status: number;
  body: T | null;
}

export function sidecarConfigured(): boolean {
  return Boolean(process.env.KOSHA_BACKUP_API_TOKEN);
}

export async function sidecarRequest<T>(method: string, path: string, body?: unknown): Promise<SidecarResult<T>> {
  const base = process.env.KOSHA_BACKUP_API_URL ?? "http://backup:8793";
  try {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${process.env.KOSHA_BACKUP_API_TOKEN}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let parsed: T | null = null;
    try {
      parsed = text ? (JSON.parse(text) as T) : null;
    } catch {
      parsed = null;
    }
    return { ok: response.ok, status: response.status, body: parsed };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}
```

- [ ] **Step 5: Write the route**

Create `web/src/app/api/backup/route.ts`:

```typescript
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { isAdmin } from "@/lib/admin";
import { requireAgent } from "@/lib/agent-auth";
import { BadInput } from "@/lib/validate";
import { getBackupConfig, parseBackupRetention, parseBackupSchedule, setBackupConfig } from "@kosha/backup/config";
import { parseDestination } from "@kosha/backup/env";
import { getSecret, loadSecretsKey, setSecret } from "@kosha/secrets";
import { sidecarConfigured, sidecarRequest } from "@/lib/backup-sidecar";

/** Config + destination flag + sidecar backup list. The list degrades: the
 *  sidecar being down must not make settings unreadable. */
async function backupPayload() {
  const { db } = koshaDeps();
  const cfg = await getBackupConfig(db);
  let destinationSet: boolean | null = null;
  try {
    // getSecret resolves undefined for a missing row (never null)
    destinationSet = (await getSecret(db, loadSecretsKey(), "backup.destination")) !== undefined;
  } catch {
    destinationSet = null; // KOSHA_SECRETS_KEY unset — cannot tell
  }
  let backups: unknown[] | null = null;
  let backupsError: string | null = null;
  if (sidecarConfigured()) {
    const result = await sidecarRequest<unknown[]>("GET", "/backups");
    if (result.ok && Array.isArray(result.body)) backups = result.body;
    else backupsError = result.status === 0 ? "sidecar unreachable" : `sidecar list failed (${result.status})`;
  }
  return { schedule: cfg.schedule ?? null, retention: cfg.retention ?? null, destinationSet, backups, backupsError };
}

/** Parser errors are caller-safe messages; errorResponse maps BadInput to 400. */
function asBadInput(error: unknown): never {
  throw new BadInput(error instanceof Error ? error.message : String(error));
}

export async function GET() {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    return json(await backupPayload());
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  if (!isAdmin(caller)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  let body: Record<string, unknown>;
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
    body = raw as Record<string, unknown>;
  } catch {
    return json({ error: "backup body must be a JSON object" }, 400);
  }
  try {
    const { db } = koshaDeps();
    if (body.schedule !== undefined) {
      let schedule: string | null;
      try {
        schedule = parseBackupSchedule(body.schedule);
      } catch (error) {
        asBadInput(error);
      }
      await setBackupConfig(db, { schedule: schedule ?? null });
    }
    if (body.retention !== undefined) {
      let retention: number | null;
      try {
        retention = parseBackupRetention(body.retention);
      } catch (error) {
        asBadInput(error);
      }
      await setBackupConfig(db, { retention: retention ?? null });
    }
    if (body.destination !== undefined && body.destination !== null) {
      if (typeof body.destination !== "string" || !body.destination.trim()) {
        throw new BadInput("destination must be a non-empty JSON string");
      }
      try {
        parseDestination(body.destination.trim());
      } catch (error) {
        asBadInput(error);
      }
      await setSecret(db, loadSecretsKey(), "backup.destination", body.destination.trim());
    }
    return json(await backupPayload());
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST() {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  if (!isAdmin(caller)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  if (!sidecarConfigured()) return json({ error: "backup sidecar not configured (KOSHA_BACKUP_API_TOKEN)" }, 503);
  const result = await sidecarRequest<{ ok: boolean; retainError?: string }>("POST", "/backups");
  const status = result.ok ? 200 : result.status >= 400 ? result.status : 502;
  return json(result.body ?? { error: "backup sidecar unreachable" }, status);
}
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `npm test -w web -- src/app/api/backup && npm run typecheck`
Expected: 15 web tests PASS; typecheck clean.

- [ ] **Step 7: Commit**

```bash
git add docker-compose.yml web/src/lib/backup-sidecar.ts web/src/app/api/backup/route.ts web/src/app/api/backup/routes.test.ts
git commit -m "feat(web): /api/backup settings + list + backup-now routes (Phase 9 / E2, ZOS-388)"
```

---

### Task 5: `/api/backup/restore` route

**Files:**
- Create: `web/src/app/api/backup/restore/route.ts`
- Test: `web/src/app/api/backup/restore/routes.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `web/src/app/api/backup/restore/routes.test.ts`:

```typescript
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { requireAgent } from "@/lib/agent-auth";
import { sidecarConfigured, sidecarRequest } from "@/lib/backup-sidecar";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/agent-auth", () => ({ requireAgent: vi.fn() }));
vi.mock("@/lib/backup-sidecar", () => ({ sidecarConfigured: vi.fn(), sidecarRequest: vi.fn() }));

const agent = { entity: "drill", email: "drill@kosha.local", viaToken: true };
const post = (body?: unknown) =>
  new Request("http://localhost/api/backup/restore", {
    method: "POST",
    ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });

describe("backup restore API (Phase 9 / E2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(requireAgent).mockResolvedValue(agent);
    vi.mocked(sidecarConfigured).mockReturnValue(true);
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: true, status: 200, body: { backup: "base_x", staged: 3 } });
  });

  it("rejects anonymous callers", async () => {
    vi.mocked(requireAgent).mockResolvedValue(null);
    expect((await POST(post({}))).status).toBe(401);
  });

  it("rejects non-admins with 403", async () => {
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    expect((await POST(post({}))).status).toBe(403);
  });

  it("answers 503 when the sidecar token is unset", async () => {
    vi.mocked(sidecarConfigured).mockReturnValue(false);
    expect((await POST(post({}))).status).toBe(503);
  });

  it("rejects a non-JSON or non-object body with 400", async () => {
    expect((await POST(new Request("http://localhost/api/backup/restore", { method: "POST", body: "nope" }))).status).toBe(400);
    expect((await POST(post([1]))).status).toBe(400);
  });

  it("rejects a bad recoveryTargetTime with 400", async () => {
    expect((await POST(post({ recoveryTargetTime: "yesterday" }))).status).toBe(400);
  });

  it("forwards the target to the sidecar and returns the staging result + runbook note", async () => {
    const res = await POST(post({ recoveryTargetTime: "2026-12-20T03:00:00Z" }));
    expect(res.status).toBe(200);
    expect(sidecarRequest).toHaveBeenCalledWith("POST", "/restore", { recoveryTargetTime: "2026-12-20T03:00:00Z" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.backup).toBe("base_x");
    expect(body.staged).toBe(3);
    expect(String(body.note)).toContain("db-restore");
  });

  it("forwards a sidecar staging failure", async () => {
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: false, status: 400, body: { error: "recoveryTargetTime must be an ISO timestamp" } });
    const res = await POST(post({ recoveryTargetTime: "2026-12-20T03:00:00Z" }));
    expect(res.status).toBe(400);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -w web -- src/app/api/backup/restore`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the route**

Create `web/src/app/api/backup/restore/route.ts`:

```typescript
import { headers } from "next/headers";
import { json } from "@/lib/http";
import { isAdmin } from "@/lib/admin";
import { requireAgent } from "@/lib/agent-auth";
import { sidecarConfigured, sidecarRequest } from "@/lib/backup-sidecar";

/** Restore-to-any-point (Phase 9 / E2): forwards the target to the sidecar,
 *  which stages WAL + marker into backup-staging. NEVER touches the live
 *  database (locked decision): starting the restored instance (compose
 *  profile `restore`) and cutover are manual runbook steps. The sidecar
 *  re-validates the body authoritatively; this route only pre-filters the
 *  picker's shape so obvious mistakes 400 here. */
export async function POST(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  if (!isAdmin(caller)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  if (!sidecarConfigured()) return json({ error: "backup sidecar not configured (KOSHA_BACKUP_API_TOKEN)" }, 503);
  let body: Record<string, unknown>;
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
    body = raw as Record<string, unknown>;
  } catch {
    return json({ error: "restore body must be a JSON object" }, 400);
  }
  const time = body.recoveryTargetTime;
  if (time !== undefined && (typeof time !== "string" || Number.isNaN(Date.parse(time)))) {
    return json({ error: "recoveryTargetTime must be an ISO timestamp" }, 400);
  }
  const result = await sidecarRequest<{ backup: string; staged: number }>("POST", "/restore", body);
  if (!result.ok) {
    return json(result.body ?? { error: "restore staging failed" }, result.status >= 400 ? result.status : 502);
  }
  return json({
    ...(result.body ?? {}),
    note: "Staged on the sidecar. Start the restore instance manually (docker compose up -d db-restore), then follow the cutover runbook in docs/backup.md — the dashboard never touches live data.",
  });
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -w web -- src/app/api/backup/restore && npm run typecheck`
Expected: 7 web tests PASS; typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add web/src/app/api/backup/restore/
git commit -m "feat(web): /api/backup/restore stages PITR via the sidecar (Phase 9 / E2, ZOS-388)"
```

---

### Task 6: `/backup` page + admin component + nav

**Files:**
- Create: `web/src/app/backup/page.tsx`
- Create: `web/src/components/backup-admin.tsx`
- Modify: `web/src/components/shell.tsx` (nav array)

No component tests — house precedent: settings-form/sources-admin/users-admin have none; all logic lives in the route tests (Tasks 4–5).

- [ ] **Step 1: Write the page**

Create `web/src/app/backup/page.tsx` (mirrors `web/src/app/settings/page.tsx`):

```tsx
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Shell } from "@/components/shell";
import { BackupAdmin } from "@/components/backup-admin";
import { getUser } from "@/lib/session";

export default async function BackupPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/backup");
  return (
    <Shell user={user}>
      <PageHeader
        title="Backup"
        description="Schedule, retention and destination for the backup sidecar, the backup list, and restore-to-any-point. Restore stages a separate instance — it never touches live data; starting it and cutover are manual runbook steps (docs/backup.md)."
      />
      <BackupAdmin />
    </Shell>
  );
}
```

- [ ] **Step 2: Write the admin component**

Create `web/src/components/backup-admin.tsx` (component set mirrors settings-form/sources-admin: Button, Field/FieldLabel, Input, Table):

```tsx
"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface BackupRow {
  backup_name: string;
  time?: string;
}

interface Payload {
  schedule: string | null;
  retention: number | null;
  destinationSet: boolean | null;
  backups: BackupRow[] | null;
  backupsError: string | null;
}

export function BackupAdmin() {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [schedule, setSchedule] = useState("");
  const [retention, setRetention] = useState("");
  const [destination, setDestination] = useState("");
  const [restoreTarget, setRestoreTarget] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const response = await fetch("/api/backup");
    const body = (await response.json()) as Payload & { error?: string };
    if (!response.ok) throw new Error(body.error ?? `load failed: ${response.status}`);
    setPayload(body);
    setSchedule(body.schedule ?? "");
    setRetention(body.retention === null ? "" : String(body.retention));
  }, []);

  useEffect(() => {
    reload().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, [reload]);

  async function call(method: "PUT" | "POST", path: string, body?: unknown): Promise<void> {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const response = await fetch(path, {
        method,
        ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? `${method} ${path} failed: ${response.status}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      throw cause;
    } finally {
      setBusy(false);
    }
  }

  async function save(): Promise<void> {
    const ret = retention.trim();
    if (ret !== "" && !/^\d+$/.test(ret)) {
      setError("Retention must be a whole number");
      return;
    }
    try {
      const patch: Record<string, unknown> = {
        schedule: schedule.trim() === "" ? null : schedule.trim(),
        retention: ret === "" ? null : Number(ret),
      };
      if (destination.trim()) patch.destination = destination.trim();
      await call("PUT", "/api/backup", patch);
      setDestination("");
      setNote("Saved — the sidecar re-reads settings each tick; the next matching minute fires.");
      await reload();
    } catch {
      /* surfaced by call */
    }
  }

  async function backupNow(): Promise<void> {
    try {
      await call("POST", "/api/backup");
      setNote("Backup pushed.");
      await reload();
    } catch {
      /* surfaced by call */
    }
  }

  async function stageRestore(): Promise<void> {
    if (!restoreTarget) {
      setError("Pick a restore target time first");
      return;
    }
    try {
      await call("POST", "/api/backup/restore", { recoveryTargetTime: new Date(restoreTarget).toISOString() });
      setNote("Restore staged. Start the instance manually: docker compose up -d db-restore — then follow the cutover runbook.");
    } catch {
      /* surfaced by call */
    }
  }

  if (!payload) {
    if (error) return <p className="text-[13px] text-destructive">{error}</p>;
    return <p className="text-[13px] text-muted-foreground">Loading backup settings…</p>;
  }

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <Field>
        <FieldLabel>Schedule (5-field cron, blank = off — e.g. 0 4 * * *)</FieldLabel>
        <Input value={schedule} placeholder="off" onChange={(e) => setSchedule(e.target.value)} />
      </Field>
      <Field>
        <FieldLabel>Retain (full backups, blank = env default 7)</FieldLabel>
        <Input value={retention} inputMode="numeric" onChange={(e) => setRetention(e.target.value)} />
      </Field>
      <Field>
        <FieldLabel>
          Destination — {payload.destinationSet === null ? "unknown (secrets key unset)" : payload.destinationSet ? "stored (write to replace)" : "not set"}
        </FieldLabel>
        <Input
          value={destination}
          placeholder='{"type":"file","prefix":"/backups/kosha"}'
          onChange={(e) => setDestination(e.target.value)}
        />
      </Field>
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => void save()}>Save</Button>
        <Button variant="outline" disabled={busy} onClick={() => void backupNow()}>Back up now</Button>
      </div>

      <div className="flex flex-col gap-2">
        <FieldLabel>Backups{payload.backupsError ? ` — ${payload.backupsError}` : ""}</FieldLabel>
        {payload.backups && payload.backups.length > 0 ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Time</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payload.backups.map((b) => (
                <TableRow key={b.backup_name}>
                  <TableCell className="font-mono text-[12px]">{b.backup_name}</TableCell>
                  <TableCell>{b.time ?? ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-[13px] text-muted-foreground">{payload.backupsError ?? "No backups yet."}</p>
        )}
      </div>

      <Field>
        <FieldLabel>Restore to any point (target time, local)</FieldLabel>
        <div className="flex items-center gap-2">
          <Input type="datetime-local" value={restoreTarget} onChange={(e) => setRestoreTarget(e.target.value)} />
          <Button variant="outline" disabled={busy} onClick={() => void stageRestore()}>Stage restore</Button>
        </div>
        <p className="text-[12px] text-muted-foreground">
          Stages a separate db-restore instance — never the live database. Starting it and cutover are manual
          runbook steps (docs/backup.md §Cutover).
        </p>
      </Field>

      {error && <p className="text-[13px] text-destructive">{error}</p>}
      {note && <p className="text-[13px] text-muted-foreground">{note}</p>}
    </div>
  );
}
```

- [ ] **Step 3: Add the nav entry**

In `web/src/components/shell.tsx`, in the `nav` array, after the Sources entry:

```typescript
  { href: "/backup", label: "Backup", hint: "Schedule, retention, restore" },
```

- [ ] **Step 4: Verify build + full green**

Run: `npm test && npm run typecheck`
Expected: all green (root 348 + new; web 105 + new); typechecks clean.

- [ ] **Step 5: Commit**

```bash
git add web/src/app/backup/page.tsx web/src/components/backup-admin.tsx web/src/components/shell.tsx
git commit -m "feat(web): /backup dashboard page — settings, list, restore picker (Phase 9 / E2, ZOS-388)"
```

---

### Task 7: Drill — dashboard-driven legs + GH-hosted CI workflow

**Files:**
- Modify: `scripts/backup-drill.sh`
- Create: `.github/workflows/backup-drill.yml`

The drill is the Done criterion — run it locally **before** pushing (Phase 8 lesson: gates green twice, the real binary caught the Critical in review round 3). The local stack is an ephemeral drill stack (fresh volumes, dummy env); teardown after.

- [ ] **Step 1: Extend `scripts/backup-drill.sh`**

Insert a dashboard-auth section after the `pass "destination secret"` line:

```bash
echo "== drill: dashboard auth (upload-token bearer)"
# add-user exits 1 on a duplicate — re-runs on the same stack are fine.
docker compose exec -T app sh -c 'cd web && npx tsx scripts/add-user.ts --email drill@kosha.local --name Drill --entity drill' >/dev/null 2>&1 || true
DRILL_TOKEN="kosha-drill-token"
DRILL_HASH=$(printf '%s' "$DRILL_TOKEN" | sha256sum | cut -d' ' -f1)
$PSQL -c "INSERT INTO agent_tokens (user_id, token_hash) SELECT id, '$DRILL_HASH' FROM \"user\" WHERE email = 'drill@kosha.local' ON CONFLICT (token_hash) DO NOTHING;" >/dev/null
DASH="http://localhost:${KOSHA_PORT:-8791}"
dash() { # dash <METHOD> <PATH> [json-body] — dashboard API, host side, bearer
  local method="$1" path="$2" body="${3:-}"
  local args=(-sf -X "$method" "$DASH$path" -H "authorization: Bearer $DRILL_TOKEN" -H 'content-type: application/json')
  [[ -n "$body" ]] && args+=(--data "$body")
  curl "${args[@]}"
}
dash GET /api/backup >/dev/null || fail "dashboard API not reachable with drill token"
pass "dashboard auth"
```

Insert a settings leg after `pass "full restore (seed + mutate visible)"`:

```bash
echo "== drill: dashboard settings + on-demand backup"
dash PUT /api/backup '{"retention":3,"schedule":"0 4 * * *"}' >/dev/null
SETTINGS=$(dash GET /api/backup)
grep -q '"retention":3' <<<"$SETTINGS" || fail "dashboard: retention row not reflected"
grep -q '"schedule":"0 4 * * *"' <<<"$SETTINGS" || fail "dashboard: schedule row not reflected"
dash POST /api/backup >/dev/null || fail "dashboard POST /api/backup failed"
$PSQL -c "SELECT pg_switch_wal();" >/dev/null
sleep 3
# The scheduler must not fire a base backup while the PITR leg is in flight
# (a due push would start past TARGET and break stageRestore's newest-backup
# pick). Clear the schedule for the leg; re-enable it after the leg passes.
dash PUT /api/backup '{"schedule":null}' >/dev/null || fail "dashboard: schedule clear failed"
pass "dashboard settings + backup-now"
```

In the PITR leg, replace the sidecar-direct trigger:

```bash
api POST /restore "{\"recoveryTargetTime\":\"${TARGET}\"}" >/dev/null || fail "PITR restore request failed"
```

with the dashboard-driven trigger:

```bash
# E2 Done criterion: the PITR trigger goes through the dashboard API — the
# same surface the /backup picker uses.
dash POST /api/backup/restore "{\"recoveryTargetTime\":\"${TARGET}\"}" >/dev/null || fail "dashboard PITR restore request failed"
```

After `pass "PITR restore (target honored)"`, re-enable the schedule the settings leg cleared (leave the stack in the state the admin set):

```bash
dash PUT /api/backup '{"schedule":"0 4 * * *"}' >/dev/null || fail "dashboard: schedule re-enable failed"
```

- [ ] **Step 2: Create the CI workflow**

Create `.github/workflows/backup-drill.yml`:

```yaml
name: backup-drill

# E2 Done criterion: the backup drill (seed -> backup -> mutate -> restore ->
# verify, incl. the dashboard-driven legs) runs on a GitHub-hosted Docker
# runner. GH-hosted: no tailnet, no repo secrets — every env value below is a
# dummy for an ephemeral drill stack. Triggers mirror bench.yml (push-to-main +
# workflow_dispatch); a pull_request trigger would be safe here (no
# self-hosted runner, no credentials) but is kept out to match the house pattern.
on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  drill:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    env:
      KOSHA_BACKUP_API_TOKEN: drill-token
      KOSHA_DB_REPLICATION_PASSWORD: drill-repl-password
      # Dummy 64-hex D0 key — ephemeral CI stack only, never a real secret.
      KOSHA_SECRETS_KEY: "0000000000000000000000000000000000000000000000000000000000000000"
      KOSHA_ADMIN_EMAILS: drill@kosha.local
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
      - name: Build + start stack
        run: docker compose up -d --build db backup app
      - name: Wait for app
        run: |
          for i in $(seq 1 60); do
            curl -sf http://localhost:8791/ >/dev/null 2>&1 && exit 0
            sleep 5
          done
          docker compose logs app
          exit 1
      - name: Drill
        run: bash scripts/backup-drill.sh
      - name: Logs on failure
        if: failure()
        run: docker compose logs --no-color > /tmp/drill-logs.txt; tail -n 200 /tmp/drill-logs.txt
      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
        if: failure()
        with:
          name: drill-logs
          path: /tmp/drill-logs.txt
```

- [ ] **Step 3: Run the drill locally (Docker available on this box)**

```bash
cd /home/arjun/code/pi-packages/kosha-phase-9-dashboard-backup-settings
export KOSHA_DB_REPLICATION_PASSWORD='drill-repl-password'
export KOSHA_BACKUP_API_TOKEN='drill-token'
export KOSHA_SECRETS_KEY="$(openssl rand -hex 32)"
export KOSHA_ADMIN_EMAILS='drill@kosha.local'
docker compose up -d --build db backup app
bash scripts/backup-drill.sh
```

Expected: every section prints PASS, ends `DRILL PASS`. If a leg flakes on timing (wal-receive shipping), the script's existing sleeps apply — do NOT weaken assertions; fix the real cause. If Docker is genuinely unavailable in the execution environment, stop and report — the drill is the Done criterion and must not be skipped silently.

- [ ] **Step 4: Tear down the drill stack**

```bash
docker compose down -v --remove-orphans
```

(Destroys only this compose project's ephemeral drill volumes — the stack is drill-only, fresh volumes, no real data. This is the standard phase-workflow teardown.)

- [ ] **Step 5: Commit**

```bash
git add scripts/backup-drill.sh .github/workflows/backup-drill.yml
git commit -m "ci(backup): dashboard-driven drill legs + GH-hosted drill workflow (Phase 9 / E2, ZOS-388)"
```

---

### Task 8: Docs — docs/backup.md + CONTEXT.md

**Files:**
- Modify: `docs/backup.md`
- Modify: `CONTEXT.md`

- [ ] **Step 1: Update `docs/backup.md`**

In the "Required env" paragraph of §Setup, extend the optional list: `KOSHA_BACKUP_API_TOKEN` is now also read by the **app** service (dashboard routes; empty = 503), and add `KOSHA_BACKUP_API_URL` (default `http://backup:8793`).

Append a new section before `## Limits`:

```markdown
## Dashboard (Phase 9 / E2)

The `/backup` page (admin) manages everything: schedule (5-field cron, stored
as settings row `backup.schedule`; blank = off), retention (row
`backup.retention`, blank = `KOSHA_BACKUP_RETAIN_FULL`), destination
(D0 secret `backup.destination` — write-only, shown as stored/not-set), the
backup list, and restore-to-any-point.

- Scheduling runs **in the sidecar**: a 60s loop reads the schedule row and
  fires the same push + retention path as `POST /backups`. Backups keep
  running when the dashboard is down. A sidecar restart fires one immediate
  backup (retention prunes it); a schedule saved after startup anchors when
  the loop first sees it (next matching minute, never immediately); a missed
  window costs cadence, not data.
- The dashboard reaches the sidecar over the compose network
  (`KOSHA_BACKUP_API_URL`, bearer `KOSHA_BACKUP_API_TOKEN` on the app
  service). Auth: upload-token bearer or session cookie + admin gate.
- Restore stages only (`POST /api/backup/restore` → sidecar `/restore`):
  starting `db-restore` and cutover stay manual (§Cutover). The dashboard
  never touches live data.
- Retention prunes old FULLs after every push; restore targets older than
  the retained set are gone by design.
- CI: `.github/workflows/backup-drill.yml` runs `scripts/backup-drill.sh`
  (incl. dashboard-driven legs) on a GitHub-hosted runner, push-to-main +
  workflow_dispatch.
```

- [ ] **Step 2: Update `CONTEXT.md`**

Extend the "Backup (Phase 8 / E1)" bullet list with:

```markdown
- Phase 9 / E2: schedule + retention in settings rows (`backup.schedule`,
  `backup.retention`; env defaults stand), sidecar scheduler loop (60s),
  dashboard `/backup` + `/api/backup*` routes (app env `KOSHA_BACKUP_API_TOKEN`,
  `KOSHA_BACKUP_API_URL`), drill extended with dashboard legs +
  `.github/workflows/backup-drill.yml` (GH-hosted). Restore stages only —
  cutover manual.
```

- [ ] **Step 3: Commit**

```bash
git add docs/backup.md CONTEXT.md
git commit -m "docs(backup): dashboard settings, sidecar scheduler, CI drill (Phase 9 / E2, ZOS-388)"
```

---

### Task 9: Full green + handoff

**Files:** none (this plan file's checkboxes).

- [ ] **Step 1: Full suite + typecheck**

Run: `npm test && npm run typecheck`
Expected: root vitest green (baseline 348 + new: backup-config 10, backup-api +7 → **365**), web vitest green (baseline 105 + new: backup routes 15, restore routes 7 → **127**); both typechecks clean. If counts differ, reconcile: every test you added must be counted; nothing may silently drop.

- [ ] **Step 2: Re-run the drill one final time** (same commands as Task 7 Step 3–4)

Expected: `DRILL PASS`. This is the Done criterion — do not push without it.

- [ ] **Step 3: Commit the plan's own checkboxes**

```bash
sed -i 's/^- \[ \] /- [x] /' docs/superpowers/plans/2026-12-20-kosha-growth-roadmap-phase-9-dashboard-backup-settings.md
git add docs/superpowers/plans/2026-12-20-kosha-growth-roadmap-phase-9-dashboard-backup-settings.md
git commit -m "docs: tick Phase 9 plan checkboxes"
```

- [ ] **Step 4: Push + PR (do NOT merge without Arjun's explicit go-ahead)**

```bash
git push -u origin phase-9-dashboard-backup-settings
gh pr create --repo zosmaai/kosha --title "Phase 9: Dashboard backup settings (E2)" --body "<summary: files, test counts, drill result local + CI note, ticket ref ZOS-388, deviations documented>"
```

- [ ] **Step 5: After review rounds fix Critical/Important findings, then merge on go-ahead**

Merge go-ahead comes from Arjun via Plannotator Inbox — never merge on your own initiative. Merge convention: `gh pr merge N --repo zosmaai/kosha --merge --delete-branch` (merge-commit style, Phases 1–7), then `git pull --ff-only` on the main checkout, remove the worktree, tear down any stack.

- [ ] **Step 6: Close out (do NOT skip)**

Mark ZOS-388 **Done** in Linear (`linear issue update ZOS-388 --state Done` or the CLI equivalent) with a comment citing the merge commit + test counts + drill result. ZOS-389 (E3) stays Backlog until E2 is merged.

---

## Manual verification (after deploy, not unit-testable)

1. `docker compose up -d` with `KOSHA_BACKUP_API_TOKEN` set; the `/backup` page loads for a signed-in admin.
2. Save schedule `0 4 * * *` + retention 3; the sidecar log shows a scheduled push at the next 04:00; `GET /api/backup` reflects both rows.
3. "Back up now" pushes a base backup; the list shows it; the destination (file prefix or bucket) contains it.
4. Set a destination via the UI; `backup.destination` secret is replaced (sidecar picks it up after `docker compose restart backup` — wal-receive resolves destination only at start, unchanged from E1).
5. Stage a restore to a time before a known mutation; `docker compose up -d db-restore`; the 8792 instance excludes the mutation (same as E1 §Restore recipe).
6. GH Actions: the `backup-drill` workflow is green on the merge commit.

## Out of scope (deliberate)

- Export/import + append-only guarantee (Phase 9 / E3 — ZOS-389, separate plan).
- Cutover automation; dashboard must never destroy live data (locked decision).
- Restore into the live database (whole-cluster restore is the product).
- Per-backup delete from the UI; incremental retain; bucket lifecycle rules.
- Timeline tracking beyond the single-timeline assumption.
- Sidecar auth changes; worker involvement in backup scheduling.