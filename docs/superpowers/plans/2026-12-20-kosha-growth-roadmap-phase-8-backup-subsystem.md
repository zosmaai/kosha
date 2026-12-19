# Kosha Growth Roadmap — Phase 8: Backup subsystem (E1) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replication-based backup/restore for the company-brain Postgres: a sidecar container streams WAL to a destination via WAL-G (`wal-receive`), a token-gated control API triggers on-demand base backups and PITR staging, and a separate `db-restore` container restores a whole cluster to any point and exposes it for inspection — cutover stays a manual runbook.

**Architecture:** Sidecar isolation (locked decision, roadmap rev 7): the main `db` service stays the stock pgvector image; all WAL-G machinery lives in a separate `backup` sidecar image that mounts the db volume read-only plus a shared staging volume. Replication uses a dedicated `kosha_replicator` REPLICATION role (created idempotently by `scripts/migrate.ts`, never the brain superuser), authenticated via a pg_hba entry added by a fresh-volume init hook (runbook for existing volumes). RPO ≤ 5 min: the sidecar's control API runs a `pg_switch_wal()` keepalive loop (idle-safe) that
forces segment switches — `archive_mode` stays off (so `archive_timeout` is a no-op and is not
used), and no archive_command leaks into the db container. `db-restore` is a separate image pre-declared in compose on port 8792, idle until the sidecar writes a marker + handoff files into the staging volume; it fetches the base backup, replays staged WAL to the target, promotes, and serves queries.

**Tech Stack:** TypeScript (ESM, Node ≥ 24), `node:http` control API (no new deps), `pg`, vitest, Docker Compose, WAL-G v3.0.10 (`wal-g-pg-24.04-amd64` release binary), Postgres 18 (pgvector/pgvector:0.8.7-pg18-trixie).

**Roadmap:** `docs/superpowers/roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md` §Phase 8.

**Phase:** Phase 8: Backup subsystem (E1). Ticket ZOS-387. Phase 9 (ZOS-388 dashboard UI, ZOS-389 import/export) is out of scope.

---

## Requirements (from tickets + roadmap — do not re-derive)

- **ZOS-387 (E1):** WAL-G sidecar container (backup + PITR + retention), separate from the main DB image. Done = replication prerequisites (REPLICATION role, pg_hba runbook); sidecar streams WAL; control API triggers backups; `db-restore` image restores whole-cluster to any point and exposes it on its own port; cutover is a manual runbook; RPO target stated (default ≤ 5 min via `archive_timeout` or periodic `pg_switch_wal()`); `max_slot_wal_keep_size` bounded; retention policy documented; documented restore recipe incl. disaster recovery; dashboard never destroys live data (cutover UI is Phase 9).
- **Locked decisions (ZOS-395 rev 7):** sidecar isolation; whole-cluster restore is the product (not restore-into-live-DB); `db-restore` on a separate compose-declared port; DR exception = offline copy of master key + destination creds is the only allowed exception to no-plaintext-secrets, needed for recovery after DB loss.
- **Done criterion:** a seed → backup → mutate → restore → verify drill passes (Task 7 script; §Manual verification for the post-deploy run).
- **Phase boundary health:** additive — new services/images/scripts/docs; the `db` service image and data layout are unchanged; existing env keys keep working (new keys default to safe empty values); tests green.

## Documented exclusions (decided here, with reasons — not gaps)

1. **No scheduled backups in E1.** The control API is on-demand (`POST /backups`); scheduling lands with the Phase 9 dashboard (E2). Retention still applies on every manual backup.
2. **No archive_command / archive_mode.** WAL ships via the replication stream (`wal-receive`), never via archiving — that is what keeps the db container stock. RPO is enforced by the keepalive loop (`pg_switch_wal()` every `KOSHA_BACKUP_RPO_MS`), not by archiving; `archive_timeout` is a no-op with `archive_mode=off`.
3. **No restore into the live database.** Whole-cluster restore only (locked decision). The `db-restore` instance is for inspection/cutover runbook; the dashboard (Phase 9) must never trigger anything that destroys live data.
4. **No automated cutover.** After `db-restore` promotes, switching the app/worker to it is a manual runbook step (docs/backup.md §Cutover). Phase 9 may build UI around the runbook; E1 does not.
5. **Single timeline assumption.** Restore staging derives the start segment from `start_lsn` assuming timeline 1 (no standby promotion before backup). kosha v1 runs one box; document the limit rather than build timeline tracking.
6. **No S3 multipart/lifecycle management.** Retention is `wal-g delete retain FULL <n> --confirm` run by the sidecar after each backup; bucket lifecycle rules (if any) are the operator's call, documented in docs/backup.md.
7. **The sidecar control API has no published port.** It is reachable only on the compose network (token-gated anyway). Operators/drill reach it via `docker compose exec backup node …` — documented, not a gap.

## File Structure

**Root (create):**
| File | Responsibility |
|---|---|
| `src/backup/wal.ts` | Pure WAL segment-name math: LSN → 24-char segment name; stageable-name filter |
| `src/backup/env.ts` | `backup.destination` JSON validation (`parseDestination`) → WALG_*/AWS_* env (`buildWalgEnv`) |
| `src/backup/restore.ts` | Staging orchestration: pick backup, stage WAL from start segment, write handoff + marker |
| `src/backup/resolve-env.ts` | Resolve `backup.destination` secret → shell-quoted WALG_*/AWS_* env lines (used by the entrypoint loop) |
| `src/backup/api.ts` | `node:http` control API (auth, /backups, /restore) + RPO keepalive loop (main guard) |
| `docker/backup-sidecar/Dockerfile` | node:24-trixie-slim + pinned wal-g binary + repo + npm ci |
| `docker/backup-sidecar/entrypoint.sh` | Supervised `wal-g wal-receive` loop (re-resolves destination each pass) + exec control API |
| `docker/db-restore/Dockerfile` | pgvector image + pinned wal-g binary + entrypoint |
| `docker/db-restore/entrypoint.sh` | Wait for marker → fetch base backup → recovery settings → exec postgres |
| `docker/db-init/10-replication-hba.sh` | Fresh-volume pg_hba hook for the replication role |
| `scripts/backup-drill.sh` | Seed → backup → mutate → restore → verify drill (Done criterion) |
| `docs/backup.md` | Setup, RPO/retention, restore recipe, DR, cutover runbook, drill, limits |
| `tests/backup-wal.test.ts`, `tests/backup-env.test.ts`, `tests/backup-resolve.test.ts`, `tests/backup-restore.test.ts`, `tests/backup-api.test.ts` | Unit coverage for the above |

**Root (modify):**
| File | Change |
|---|---|
| `scripts/migrate.ts` | Idempotent `kosha_replicator` REPLICATION role creation (env-gated, 42710-tolerant) |
| `docker-compose.yml` | db: command args + init mount; app/worker: replication-password env; new `backup` + `db-restore` services; 3 new volumes |
| `package.json` | `backup-api` script |
| `CONTEXT.md` | Backup subsystem section (services, env keys, volumes, ports) |
| `docs/setup.md` | Pointer to docs/backup.md |
| `tests/migrate.test.ts` | Role-creation coverage |

---

### Task 1: Worktree + branch

**Files:** none (git only).

- [x] **Step 1: Commit the plan doc on main, then create the Phase 8 worktree off main**

The plan doc is untracked on main; commit it first so the worktree (checked out from
main) contains it. If the worktree already exists, skip `git worktree add` and copy the
plan doc into it.

```bash
cd /home/arjun/code/pi-packages/kosha
git add docs/superpowers/plans/2026-12-20-kosha-growth-roadmap-phase-8-backup-subsystem.md
git commit -m "docs: phase 8 backup subsystem implementation plan"
git worktree add ../kosha-phase-8-backup-subsystem -b phase-8-backup-subsystem main
cd ../kosha-phase-8-backup-subsystem
# If the worktree already existed:
cp ../kosha/docs/superpowers/plans/2026-12-20-kosha-growth-roadmap-phase-8-backup-subsystem.md \
   docs/superpowers/plans/
```

Expected: worktree listed at `/home/arjun/code/pi-packages/kosha-phase-8-backup-subsystem`, branch `phase-8-backup-subsystem`.

- [x] **Step 2: Verify baseline green**

Run: `npm test && npm run typecheck`
Expected: root vitest + web vitest green (baseline: 31 root files / 312 tests); both typechecks clean.

---

### Task 2: Replication prerequisites — REPLICATION role + pg_hba

**Files:**
- Modify: `scripts/migrate.ts`
- Test: `tests/migrate.test.ts`
- Create: `docker/db-init/10-replication-hba.sh`
- Modify: `docker-compose.yml` (db service only — full file rewrite lands in Task 5)

- [x] **Step 1: Write the failing tests**

Append to the `describe("runMigrations")` block in `tests/migrate.test.ts`:

```typescript
describe("replication role (Phase 8 / E1)", () => {
  const KEY = "KOSHA_DB_REPLICATION_PASSWORD";

  it("creates kosha_replicator when the password env is set", async () => {
    const prev = process.env[KEY];
    process.env[KEY] = "rep-pass'quoted";
    try {
      const db = new FakeDb();
      await runMigrations(db, 768);
      const sql = db.calls.map((c) => c.sql).find((s) => s.includes("CREATE ROLE kosha_replicator"));
      expect(sql).toBeDefined();
      // quote doubled, never injected raw
      expect(sql).toContain("LOGIN REPLICATION PASSWORD 'rep-pass''quoted'");
    } finally {
      if (prev === undefined) delete process.env[KEY];
      else process.env[KEY] = prev;
    }
  });

  it("tolerates an existing role (duplicate_object 42710) and syncs the password", async () => {
    const prev = process.env[KEY];
    process.env[KEY] = "rep-pass";
    try {
      const db = new FakeDb((sql) => {
        if (sql.includes("CREATE ROLE kosha_replicator")) {
          const err = new Error("role already exists") as Error & { code: string };
          err.code = "42710";
          throw err;
        }
        return [];
      });
      await expect(runMigrations(db, 768)).resolves.toBeUndefined();
      const sqls = db.calls.map((c) => c.sql);
      expect(sqls.some((s) => s.includes("CREATE ROLE kosha_replicator"))).toBe(true);
      // 42710 on CREATE must not leave a changed password unapplied.
      expect(sqls.some((s) => s.includes("ALTER ROLE kosha_replicator"))).toBe(true);
    } finally {
      if (prev === undefined) delete process.env[KEY];
      else process.env[KEY] = prev;
    }
  });

  it("warns and skips when the password env is unset", async () => {
    const prev = process.env[KEY];
    delete process.env[KEY];
    try {
      const db = new FakeDb();
      await runMigrations(db, 768);
      expect(db.calls.map((c) => c.sql).some((s) => s.includes("CREATE ROLE"))).toBe(false);
    } finally {
      if (prev !== undefined) process.env[KEY] = prev;
    }
  });
});
```

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/migrate.test.ts`
Expected: the three new tests FAIL (no `CREATE ROLE` query issued); existing tests pass.

- [x] **Step 3: Add role creation to `scripts/migrate.ts`**

Append inside `runMigrations`, after the `sources.schedule` ALTER (end of function):

```typescript
  // Replication role for the backup sidecar (Phase 8 / E1): WAL-G streams WAL
  // over a dedicated REPLICATION connection, never the brain superuser.
  // Idempotent: duplicate_object (42710) means the role already exists.
  // Password comes from env only; quotes are doubled, never interpolated raw.
  const replicationPassword = process.env.KOSHA_DB_REPLICATION_PASSWORD;
  if (replicationPassword) {
    try {
      await db.query(
        `CREATE ROLE kosha_replicator LOGIN REPLICATION PASSWORD '${replicationPassword.replace(/'/g, "''")}'`,
      );
      console.log("migrated: created replication role kosha_replicator");
    } catch (err) {
      if ((err as { code?: string }).code !== "42710") throw err;
      // Role exists: keep its password in sync with the env (CREATE ROLE ...
      // PASSWORD is ignored on 42710, so a changed env would never apply).
      await db.query(
        `ALTER ROLE kosha_replicator WITH LOGIN REPLICATION PASSWORD '${replicationPassword.replace(/'/g, "''")}'`,
      );
      console.log("migrated: updated replication role kosha_replicator password");
    }
  } else {
    console.warn(
      "warning: KOSHA_DB_REPLICATION_PASSWORD unset — replication role kosha_replicator not created; WAL-G streaming cannot authenticate",
    );
  }
```

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/migrate.test.ts`
Expected: all tests in the file PASS (baseline + 3 new).

- [x] **Step 5: Create the fresh-volume pg_hba hook**

Create `docker/db-init/10-replication-hba.sh` (executable bit set via git; compose mounts it read-only):

```sh
#!/bin/sh
# Fresh-volume hook (Phase 8 / E1): allow the backup sidecar's replication role
# to connect for WAL streaming. Appends only if absent; existing volumes follow
# the runbook in docs/backup.md §Setup. $PGDATA is set by the postgres entrypoint.
set -eu
PG_HBA="$PGDATA/pg_hba.conf"
if ! grep -q "host replication kosha_replicator" "$PG_HBA"; then
  echo "host replication kosha_replicator all scram-sha-256" >> "$PG_HBA"
  echo "[db-init] added replication pg_hba entry for kosha_replicator"
fi
```

Then: `chmod +x docker/db-init/10-replication-hba.sh && git add docker/db-init/10-replication-hba.sh`

- [x] **Step 6: Wire the db service (command args + init mount)**

In `docker-compose.yml`, the `db` service becomes:

```yaml
  db:
    image: pgvector/pgvector:0.8.7-pg18-trixie
    # max_slot_wal_keep_size bounds how long a dead sidecar's slot retains WAL
    # before it is invalidated (invalidation => WAL gap => take a fresh base
    # backup; docs/backup.md). RPO is carried by the sidecar keepalive loop,
    # not archive_timeout (a no-op with archive_mode=off).
    command: ["postgres", "-c", "wal_level=replica", "-c", "max_slot_wal_keep_size=2GB"]
    environment:
      POSTGRES_USER: brain
      POSTGRES_PASSWORD: ${KOSHA_DB_PASSWORD:-brain}
      POSTGRES_DB: brain
    volumes:
      - db:/var/lib/postgresql
      - ./docker/db-init:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U brain -d brain"]
      interval: 2s
      timeout: 3s
      retries: 30
```

Also add `KOSHA_DB_REPLICATION_PASSWORD: ${KOSHA_DB_REPLICATION_PASSWORD:-}` to the `environment` blocks of `app` and `worker` (app's CMD runs `npm run migrate`, which creates the role on every deploy).

- [x] **Step 7: Full suite + typecheck + commit**

Run: `npm test && npm run typecheck`
Expected: green.

```bash
git add scripts/migrate.ts tests/migrate.test.ts docker/db-init docker-compose.yml
git commit -m "feat(backup): replication role + pg_hba hook (Phase 8 / E1, ZOS-387)"
```

---

### Task 3: WAL segment math + destination env (pure modules)

**Files:**
- Create: `src/backup/wal.ts`, `src/backup/env.ts`
- Test: `tests/backup-wal.test.ts`, `tests/backup-env.test.ts`

- [x] **Step 1: Write the failing tests**

`tests/backup-wal.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { nextWalName, stageableWalNames, walSegmentForLsn } from "../src/backup/wal";

describe("walSegmentForLsn", () => {
  it("maps the low 32 bits to the segment number", () => {
    expect(walSegmentForLsn("0/16B6C40")).toBe("000000010000000000000001");
    expect(walSegmentForLsn("0/2000000")).toBe("000000010000000000000002");
    expect(walSegmentForLsn("0/FFFFFFFF")).toBe("0000000100000000000000FF");
  });

  it("carries the high part as the log id and honors a timeline", () => {
    expect(walSegmentForLsn("1/16B6C40")).toBe("000000010000000100000001");
    expect(walSegmentForLsn("0/16B6C40", 2)).toBe("000000020000000000000001");
  });

  it("rejects malformed LSNs", () => {
    expect(() => walSegmentForLsn("not-an-lsn")).toThrow(/invalid LSN/);
    expect(() => walSegmentForLsn("0/123")).toThrow(/invalid LSN/);
    expect(() => walSegmentForLsn("")).toThrow(/invalid LSN/);
  });
});

describe("stageableWalNames", () => {
  it("keeps names at or after the start segment, sorted", () => {
    const names = [
      "000000010000000000000001",
      "000000010000000000000002",
      "000000010000000000000003",
    ];
    expect(stageableWalNames(names, "000000010000000000000002")).toEqual([
      "000000010000000000000002",
      "000000010000000000000003",
    ]);
  });

  it("returns empty when nothing qualifies", () => {
    expect(stageableWalNames(["000000010000000000000001"], "000000010000000000000009")).toEqual([]);
  });
});

describe("nextWalName", () => {
  it("increments the low 32 bits", () => {
    expect(nextWalName("000000010000000000000001")).toBe("000000010000000000000002");
    expect(nextWalName("0000000100000000000000FF")).toBe("000000010000000000000100");
  });

  it("rejects malformed names", () => {
    expect(() => nextWalName("0000000100000000000000")).toThrow(/invalid WAL segment name/);
  });
});
```

`tests/backup-env.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { buildWalgEnv, parseDestination } from "../src/backup/env";

describe("parseDestination", () => {
  it("accepts a file destination", () => {
    expect(parseDestination(JSON.stringify({ type: "file", prefix: "/backups/kosha" }))).toEqual({
      type: "file",
      prefix: "/backups/kosha",
    });
  });

  it("accepts an s3 destination with optionals", () => {
    const dest = parseDestination(
      JSON.stringify({
        type: "s3",
        prefix: "s3://bucket/kosha",
        accessKeyId: "ak",
        secretAccessKey: "sk",
        endpoint: "https://minio.local",
        forcePathStyle: true,
      }),
    );
    expect(dest.forcePathStyle).toBe(true);
    expect(dest.endpoint).toBe("https://minio.local");
  });

  it("rejects bad shapes", () => {
    expect(() => parseDestination("not json")).toThrow(/not valid JSON/);
    expect(() => parseDestination(JSON.stringify({ type: "gcs", prefix: "x" }))).toThrow(/type/);
    expect(() => parseDestination(JSON.stringify({ type: "file" }))).toThrow(/prefix/);
    expect(() => parseDestination(JSON.stringify({ type: "s3", prefix: "s3://b/k" }))).toThrow(/accessKeyId/);
    expect(() =>
      parseDestination(JSON.stringify({ type: "s3", prefix: "/local/path", accessKeyId: "a", secretAccessKey: "s" })),
    ).toThrow(/s3:\/\//);
  });
});

describe("buildWalgEnv", () => {
  it("maps file destinations to WALG_FILE_PREFIX", () => {
    expect(buildWalgEnv({ type: "file", prefix: "/backups/kosha" })).toEqual({
      WALG_FILE_PREFIX: "/backups/kosha",
    });
  });

  it("maps s3 destinations to WALG_S3_PREFIX + AWS creds, optionals only when set", () => {
    expect(
      buildWalgEnv({ type: "s3", prefix: "s3://b/k", accessKeyId: "ak", secretAccessKey: "sk" }),
    ).toEqual({
      WALG_S3_PREFIX: "s3://b/k",
      AWS_ACCESS_KEY_ID: "ak",
      AWS_SECRET_ACCESS_KEY: "sk",
    });
    expect(
      buildWalgEnv({
        type: "s3",
        prefix: "s3://b/k",
        accessKeyId: "ak",
        secretAccessKey: "sk",
        endpoint: "https://e",
        forcePathStyle: true,
      }),
    ).toMatchObject({ AWS_ENDPOINT: "https://e", AWS_S3_FORCE_PATH_STYLE: "true" });
  });
});
```

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/backup-wal.test.ts tests/backup-env.test.ts`
Expected: FAIL — cannot resolve `../src/backup/wal` / `../src/backup/env`.

- [x] **Step 3: Implement `src/backup/wal.ts`**

```typescript
/**
 * WAL segment-name math for restore staging (Phase 8 / E1).
 * A segment filename is %08X timeline, %08X log id (high 32 bits of the LSN),
 * %08X segment number (low 32 bits >> 24). Pure — unit-tested.
 */

/** LSN ("hi/lo" hex, e.g. "0/16B6C40") -> its 24-char WAL segment name. */
export function walSegmentForLsn(lsn: string, timeline = 1): string {
  const m = /^([0-9A-Fa-f]+)\/([0-9A-Fa-f]{8})$/.exec(lsn.trim());
  if (!m) throw new Error(`invalid LSN "${lsn}" — expected hex "hi/lo" form like 0/16B6C40`);
  const hex = (n: bigint) => n.toString(16).toUpperCase().padStart(8, "0");
  return hex(BigInt(timeline)) + hex(BigInt("0x" + m[1])) + hex(BigInt("0x" + m[2]) >> 24n);
}

/** WAL names at or after the start segment (lexicographic == chronological within one timeline). */
export function stageableWalNames(names: string[], startSeg: string): string[] {
  return names.filter((n) => n >= startSeg).sort();
}

/** Next 24-char WAL segment name (increment the low 32 bits). */
export function nextWalName(name: string): string {
  if (!/^[0-9A-Fa-f]{24}$/.test(name)) throw new Error(`invalid WAL segment name "${name}"`);
  const lo = (BigInt(`0x${name.slice(16)}`) + 1n).toString(16).toUpperCase().padStart(8, "0");
  return `${name.slice(0, 16)}${lo}`;
}
```

- [x] **Step 4: Implement `src/backup/env.ts`**

```typescript
/**
 * Destination storage config for the backup sidecar (Phase 8 / E1).
 * Stored encrypted in D0 (secrets table) under the name `backup.destination`:
 *   {"type":"file","prefix":"/backups/kosha"}
 *   {"type":"s3","prefix":"s3://bucket/kosha","accessKeyId":"...","secretAccessKey":"...",
 *    "endpoint":"https://...","forcePathStyle":true}   // endpoint/forcePathStyle optional
 */

export interface DestinationConfig {
  type: "file" | "s3";
  prefix: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  endpoint?: string;
  forcePathStyle?: boolean;
}

export function parseDestination(json: string): DestinationConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("backup.destination is not valid JSON");
  }
  const d = raw as Partial<DestinationConfig> | null;
  if (!d || typeof d !== "object") throw new Error("backup.destination must be a JSON object");
  if (d.type !== "file" && d.type !== "s3") {
    throw new Error(`backup.destination.type must be "file" or "s3", got ${JSON.stringify(d.type)}`);
  }
  if (typeof d.prefix !== "string" || !d.prefix) throw new Error("backup.destination.prefix must be a non-empty string");
  if (d.type === "s3") {
    if (!/^s3:\/\//.test(d.prefix)) throw new Error('s3 destination prefix must start with "s3://"');
    if (typeof d.accessKeyId !== "string" || !d.accessKeyId) throw new Error("s3 destination needs accessKeyId");
    if (typeof d.secretAccessKey !== "string" || !d.secretAccessKey) throw new Error("s3 destination needs secretAccessKey");
    if (d.endpoint !== undefined && typeof d.endpoint !== "string") throw new Error("endpoint must be a string");
    if (d.forcePathStyle !== undefined && typeof d.forcePathStyle !== "boolean") throw new Error("forcePathStyle must be a boolean");
  }
  return d as DestinationConfig;
}

/** Map a destination to the WALG_*/AWS_* env vars wal-g reads (verified names, v3.0.10). */
export function buildWalgEnv(dest: DestinationConfig): Record<string, string> {
  if (dest.type === "file") return { WALG_FILE_PREFIX: dest.prefix };
  const env: Record<string, string> = {
    WALG_S3_PREFIX: dest.prefix,
    AWS_ACCESS_KEY_ID: dest.accessKeyId as string,
    AWS_SECRET_ACCESS_KEY: dest.secretAccessKey as string,
  };
  if (dest.endpoint) env.AWS_ENDPOINT = dest.endpoint;
  if (dest.forcePathStyle) env.AWS_S3_FORCE_PATH_STYLE = "true";
  return env;
}
```

- [x] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/backup-wal.test.ts tests/backup-env.test.ts`
Expected: PASS (12 tests).

- [x] **Step 6: Commit**

```bash
git add src/backup tests/backup-wal.test.ts tests/backup-env.test.ts
git commit -m "feat(backup): WAL segment math + destination env (Phase 8 / E1, ZOS-387)"
```

---

### Task 4: Restore staging orchestration

**Files:**
- Create: `src/backup/restore.ts`
- Test: `tests/backup-restore.test.ts`

- [x] **Step 1: Write the failing test**

`tests/backup-restore.test.ts`:

```typescript
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stageRestore } from "../src/backup/restore";

// Real wal-g backup-list --detail --json: start_lsn is a decimal uint64 and
// wal_file_name is the 24-char start segment. Fixtures mirror that shape.
const LISTING = JSON.stringify([
  { backup_name: "base_000000010000000000000001", time: "2026-12-20T00:00:00Z", wal_file_name: "000000010000000000000001", start_lsn: 16777216 },
  { backup_name: "base_000000010000000000000005", time: "2026-12-20T01:00:00Z", wal_file_name: "000000010000000000000005", start_lsn: 83886080 },
]);
// Segments the fake destination actually has (wal-fetch succeeds only for these).
const AVAILABLE = new Set(["000000010000000000000001", "000000010000000000000002", "000000010000000000000003"]);

let dir: string;
let calls: string[][];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kosha-stage-"));
  calls = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function fakeRun() {
  return async (args: string[]): Promise<string> => {
    calls.push(args);
    if (args[0] === "backup-list") return LISTING;
    if (args[0] === "wal-fetch") {
      const name = args[1];
      if (!AVAILABLE.has(name)) throw new Error(`segment ${name} not found`);
      const { writeFile } = await import("node:fs/promises");
      await writeFile(args[2], "wal-bytes");
      return "";
    }
    throw new Error(`unexpected wal-g call: ${args.join(" ")}`);
  };
}

describe("stageRestore", () => {
  it("picks the latest backup by time; nothing qualifies when its start segment is past the shipped range", async () => {
    const run = fakeRun();
    const result = await stageRestore(
      {},
      { WALG_FILE_PREFIX: "/backups/kosha" },
      { run, stagingDir: dir, log: () => {} },
    );
    // latest by time = base_...0005; its start segment ...0005 is not shipped.
    expect(result.backup).toBe("base_000000010000000000000005");
    expect(result.staged).toBe(0);
    expect(calls.map((c) => c[0])).toEqual(["backup-list", "wal-fetch"]);
    const marker = JSON.parse(await readFile(join(dir, "restore-request.json"), "utf8"));
    expect(marker.backup).toBe("base_000000010000000000000005");
    expect(await readFile(join(dir, "walg.env"), "utf8")).toContain("WALG_FILE_PREFIX='/backups/kosha'");
    expect(await readFile(join(dir, "backup-name"), "utf8")).toContain("base_000000010000000000000005");
  });

  it("fetches missing segments from the start and skips ones already staged", async () => {
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(join(dir, "wal"), { recursive: true });
    await writeFile(join(dir, "wal", "000000010000000000000002"), "existing");
    const run = fakeRun();
    const result = await stageRestore(
      { backup: "base_000000010000000000000001", recoveryTargetTime: "2026-12-20T02:00:00Z" },
      {},
      { run, stagingDir: dir, log: () => {} },
    );
    // start segment ...0001: 1 fetched, 2 pre-exists, 3 fetched, 4 misses -> stop.
    expect(result.staged).toBe(3);
    expect(calls.filter((c) => c[0] === "wal-fetch").map((c) => c[1])).toEqual([
      "000000010000000000000001",
      "000000010000000000000003",
    ]);
    const marker = JSON.parse(await readFile(join(dir, "restore-request.json"), "utf8"));
    expect(marker.recoveryTargetTime).toBe("2026-12-20T02:00:00Z");
    expect(await readFile(join(dir, "recovery-target-time"), "utf8")).toContain("2026-12-20T02:00:00Z");
  });

  it("fetches segments when the chosen backup's start segment is early enough", async () => {
    const run = fakeRun();
    const result = await stageRestore(
      { backup: "base_000000010000000000000001" },
      {},
      { run, stagingDir: dir, log: () => {} },
    );
    expect(result.staged).toBe(3);
    expect(calls.filter((c) => c[0] === "wal-fetch").map((c) => c[1])).toEqual([
      "000000010000000000000001",
      "000000010000000000000002",
      "000000010000000000000003",
    ]);
  });

  it("clears stale handoff files before staging", async () => {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(dir, "recovery-target-time"), "2020-01-01T00:00:00Z\n");
    await writeFile(join(dir, "restore-request.json"), JSON.stringify({ backup: "old" }));
    const result = await stageRestore(
      { backup: "base_000000010000000000000001" },
      {},
      { run: fakeRun(), stagingDir: dir, log: () => {} },
    );
    expect(result.staged).toBe(3);
    await expect(readFile(join(dir, "recovery-target-time"), "utf8")).rejects.toThrow();
    const marker = JSON.parse(await readFile(join(dir, "restore-request.json"), "utf8"));
    expect(marker.recoveryTargetTime).toBeNull();
  });

  it("falls back to decimal start_lsn when wal_file_name is absent", async () => {
    const run = async (args: string[]): Promise<string> => {
      calls.push(args);
      if (args[0] === "backup-list") {
        return JSON.stringify([{ backup_name: "base_x", time: "2026-12-20T00:00:00Z", start_lsn: 16777216 }]);
      }
      if (args[0] === "wal-fetch") {
        if (args[1] !== "000000010000000000000001") throw new Error("segment not found");
        const { writeFile } = await import("node:fs/promises");
        await writeFile(args[2], "wal");
        return "";
      }
      throw new Error(`unexpected: ${args[0]}`);
    };
    const result = await stageRestore({}, {}, { run, stagingDir: dir, log: () => {} });
    expect(result.backup).toBe("base_x");
    // 16777216 = 0x1000000 -> segment ...0001; fetch misses at ...0002.
    expect(result.staged).toBe(1);
  });

  it("throws when the destination has no backups", async () => {
    const run = async (args: string[]): Promise<string> => {
      calls.push(args);
      if (args[0] === "backup-list") return "[]";
      throw new Error(`unexpected: ${args[0]}`);
    };
    await expect(
      stageRestore({}, {}, { run, stagingDir: dir, log: () => {} }),
    ).rejects.toThrow(/no backups/);
  });

  it("throws when the requested backup name is unknown", async () => {
    await expect(
      stageRestore({ backup: "base_nope" }, {}, { run: fakeRun(), stagingDir: dir, log: () => {} }),
    ).rejects.toThrow(/not found/);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/backup-restore.test.ts`
Expected: FAIL — cannot resolve `../src/backup/restore`.

- [x] **Step 3: Implement `src/backup/restore.ts`**

```typescript
import { access, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nextWalName, walSegmentForLsn } from "./wal";

export interface RestoreRequest {
  backup?: string;
  recoveryTargetTime?: string;
  recoveryTargetLsn?: string;
}

export interface StageDeps {
  /** Run one wal-g command; resolves stdout, rejects on non-zero exit. */
  run: (args: string[]) => Promise<string>;
  stagingDir: string;
  log: (line: string) => void;
}

interface BackupListEntry {
  backup_name: string;
  time: string;
  /** Real wal-g JSON: start_lsn is a decimal uint64; wal_file_name is the 24-char start segment. */
  wal_file_name?: string;
  start_lsn?: number | string;
}

/** Start segment of a backup: wal_file_name when present, else start_lsn (decimal or hi/lo). */
function startSegmentOf(entry: BackupListEntry): string {
  if (typeof entry.wal_file_name === "string" && /^[0-9A-Fa-f]{24}$/.test(entry.wal_file_name)) {
    return entry.wal_file_name.toUpperCase();
  }
  const lsn = entry.start_lsn;
  if (typeof lsn === "number" && Number.isFinite(lsn)) {
    const hi = (BigInt(lsn) >> 32n).toString(16).toUpperCase().padStart(8, "0");
    const lo = (BigInt(lsn) & 0xFFFFFFFFn).toString(16).toUpperCase().padStart(8, "0");
    return walSegmentForLsn(`${hi}/${lo}`);
  }
  if (typeof lsn === "string") return walSegmentForLsn(lsn);
  throw new Error(`backup "${entry.backup_name}" has no usable start LSN`);
}

/**
 * Stage everything db-restore needs into the shared volume, marker last:
 * WAL from the backup's start segment (probe-fetch until the first miss —
 * wal-g has no wal-list), walg.env, recovery-target file(s), backup-name,
 * then restore-request.json. Per-request handoff files are cleared first so a
 * recreated db-restore never fires on a stale marker/target from a previous run.
 */
export async function stageRestore(
  req: RestoreRequest,
  walgEnv: Record<string, string>,
  deps: StageDeps,
): Promise<{ backup: string; staged: number }> {
  const listing = JSON.parse(await deps.run(["backup-list", "--detail", "--json"])) as BackupListEntry[];
  if (!Array.isArray(listing) || listing.length === 0) {
    throw new Error("no backups in destination — run a backup first (POST /backups)");
  }
  // backup-list ordering is not guaranteed; pick the entry with the max time.
  const sorted = [...listing].sort((a, b) => a.time.localeCompare(b.time));
  const pick = req.backup
    ? listing.find((b) => b.backup_name === req.backup)
    : sorted[sorted.length - 1];
  if (!pick) throw new Error(`backup "${req.backup}" not found in destination`);

  const startSeg = startSegmentOf(pick);
  const walDir = join(deps.stagingDir, "wal");
  await mkdir(walDir, { recursive: true });

  for (const f of ["restore-request.json", "restore-request.json.tmp", "recovery-target-time", "recovery-target-lsn", "backup-name"]) {
    await rm(join(deps.stagingDir, f), { force: true });
  }

  // Probe-fetch from the start segment until the first miss (a missing segment
  // ends the shipped range). Segments beyond a recovery target are harmless —
  // postgres stops at the target.
  let staged = 0;
  for (let name = startSeg; ; name = nextWalName(name)) {
    const dest = join(walDir, name);
    try {
      await access(dest);
    } catch {
      try {
        await deps.run(["wal-fetch", name, dest]);
      } catch {
        break; // miss = end of shipped WAL
      }
    }
    staged++;
  }

  const envLines = Object.entries(walgEnv)
    .map(([k, v]) => `${k}='${v.replace(/'/g, "'\\''")}'`)
    .join("\n");
  await writeFile(join(deps.stagingDir, "walg.env"), envLines + "\n");
  if (req.recoveryTargetTime) {
    await writeFile(join(deps.stagingDir, "recovery-target-time"), req.recoveryTargetTime + "\n");
  }
  if (req.recoveryTargetLsn) {
    await writeFile(join(deps.stagingDir, "recovery-target-lsn"), req.recoveryTargetLsn + "\n");
  }
  await writeFile(join(deps.stagingDir, "backup-name"), pick.backup_name + "\n");

  const marker = {
    requestedAt: new Date().toISOString(),
    backup: pick.backup_name,
    recoveryTargetTime: req.recoveryTargetTime ?? null,
    recoveryTargetLsn: req.recoveryTargetLsn ?? null,
    staged,
  };
  const tmp = join(deps.stagingDir, "restore-request.json.tmp");
  await writeFile(tmp, JSON.stringify(marker, null, 2) + "\n");
  await rename(tmp, join(deps.stagingDir, "restore-request.json")); // marker written last — db-restore polls for it

  deps.log(`staged ${staged} WAL segment(s) for backup ${pick.backup_name}`);
  return { backup: pick.backup_name, staged };
}
```

- [x] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/backup-restore.test.ts`
Expected: PASS (7 tests).

- [x] **Step 5: Commit**

```bash
git add src/backup/restore.ts tests/backup-restore.test.ts
git commit -m "feat(backup): restore staging + marker handoff (Phase 8 / E1, ZOS-387)"
```

---

### Task 5: Control API + sidecar image + compose wiring

**Files:**
- Create: `src/backup/api.ts`
- Test: `tests/backup-api.test.ts`
- Create: `docker/backup-sidecar/Dockerfile`, `docker/backup-sidecar/entrypoint.sh`
- Modify: `docker-compose.yml` (full rewrite — backup + db-restore services, volumes, env)
- Modify: `package.json` (`backup-api` script)

- [x] **Step 1: Write the failing test**

`tests/backup-api.test.ts`:

```typescript
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/secrets";
import { createApiServer, parseRestoreBody, type ApiDeps } from "../src/backup/api";
import { FakeDb } from "./fakes";

const KEY = Buffer.from("a".repeat(64), "hex");
const BLOB = encryptSecret(KEY, JSON.stringify({ type: "file", prefix: "/backups/kosha" }));

let dir: string;
let calls: string[][];
let server: ReturnType<typeof createApiServer>;
let base: string;

function deps(overrides: Partial<ApiDeps> = {}): ApiDeps {
  return {
    db: new FakeDb((sql) => (sql.includes("FROM secrets") ? [{ blob: BLOB }] : [])),
    secretsKey: KEY,
    token: "test-token",
    stagingDir: dir,
    pgdata: "/var/lib/postgresql/18/docker",
    retainFull: 7,
    pushEnv: {},
    run: async (args) => {
      calls.push(args);
      if (args[0] === "backup-list") {
        return args.includes("--detail")
          ? JSON.stringify([{ backup_name: "base_x", time: "2026-12-20T00:00:00Z", start_lsn: "0/1000000" }])
          : JSON.stringify([{ backup_name: "base_x", time: "2026-12-20T00:00:00Z" }]);
      }
      if (args[0] === "wal-fetch") {
        // Only the start segment exists in the fake destination; anything else
        // is a miss (probe-fetch stops at the first miss).
        if (args[1] !== "000000010000000000000001") throw new Error("segment not found");
        const { writeFile } = await import("node:fs/promises");
        await writeFile(args[2], "wal");
        return "";
      }
      return "";
    },
    log: () => {},
    ...overrides,
  };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kosha-api-"));
  calls = [];
  server = createApiServer(deps());
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("parseRestoreBody", () => {
  it("accepts an empty body and a target", () => {
    expect(parseRestoreBody("{}")).toEqual({});
    expect(parseRestoreBody(JSON.stringify({ recoveryTargetTime: "2026-12-20T00:00:00Z" }))).toEqual({
      recoveryTargetTime: "2026-12-20T00:00:00Z",
    });
  });
  it("rejects bad targets", () => {
    expect(() => parseRestoreBody("nope")).toThrow(/JSON/);
    expect(() => parseRestoreBody(JSON.stringify({ recoveryTargetTime: "yesterday" }))).toThrow(/ISO/);
    expect(() => parseRestoreBody(JSON.stringify({ recoveryTargetLsn: "zzz/12345678" }))).toThrow(/hi\/lo/);
    expect(() =>
      parseRestoreBody(JSON.stringify({ recoveryTargetTime: "2026-12-20T00:00:00Z", recoveryTargetLsn: "0/1000000" })),
    ).toThrow(/at most one/);
  });
});

describe("control API", () => {
  it("rejects missing/wrong tokens", async () => {
    expect((await fetch(`${base}/backups`)).status).toBe(401);
    expect((await fetch(`${base}/backups`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await fetch(`${base}/backups`, { headers: { authorization: "Bearer test-token" } })).status).toBe(200);
  });

  it("GET /backups passes the listing through", async () => {
    const res = await fetch(`${base}/backups`, { headers: { authorization: "Bearer test-token" } });
    expect(await res.json()).toEqual([{ backup_name: "base_x", time: "2026-12-20T00:00:00Z" }]);
    expect(calls.at(-1)).toEqual(["backup-list", "--json"]);
  });

  it("POST /backups pushes and retains", async () => {
    const res = await fetch(`${base}/backups`, {
      method: "POST",
      headers: { authorization: "Bearer test-token" },
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c[0])).toEqual(["backup-push", "delete"]);
    expect(calls[1]).toEqual(["delete", "retain", "FULL", "7", "--confirm"]);
  });

  it("POST /restore stages and writes the marker (secret decrypted via D0)", async () => {
    const res = await fetch(`${base}/restore`, {
      method: "POST",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: JSON.stringify({ recoveryTargetTime: "2026-12-20T01:00:00Z" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ backup: "base_x" });
    const marker = JSON.parse(await readFile(join(dir, "restore-request.json"), "utf8"));
    expect(marker.backup).toBe("base_x");
    const env = await readFile(join(dir, "walg.env"), "utf8");
    expect(env).toContain("WALG_FILE_PREFIX='/backups/kosha'");
  });

  it("POST /restore with a DR override decrypts the offline blob", async () => {
    const res = await fetch(`${base}/restore`, {
      method: "POST",
      headers: { authorization: "Bearer test-token" },
      body: JSON.stringify({
        dr: { secretsKey: "a".repeat(64), destinationBlob: BLOB },
      }),
    });
    expect(res.status).toBe(200);
    expect(await readFile(join(dir, "walg.env"), "utf8")).toContain("WALG_FILE_PREFIX='/backups/kosha'");
  });

  it("POST /restore fails 400 when backup.destination is unset", async () => {
    await new Promise<void>((r) => server.close(() => r())); // close the beforeEach server first
    const emptyDb = new FakeDb(() => []);
    server = createApiServer(deps({ db: emptyDb }));
    await new Promise<void>((r) => server.listen(0, r));
    const addr = server.address();
    const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const res = await fetch(`${url}/restore`, {
      method: "POST",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/backup.destination/);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/backup-api.test.ts`
Expected: FAIL — cannot resolve `../src/backup/api`.

- [x] **Step 3: Implement `src/backup/api.ts`**

```typescript
import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { pathToFileURL } from "node:url";
import { createDb } from "../db";
import { decryptSecret, getSecret, loadSecretsKey } from "../secrets";
import { buildWalgEnv, parseDestination } from "./env";
import { stageRestore, type RestoreRequest } from "./restore";

export interface ApiDeps {
  db: import("../db").Db;
  secretsKey: Buffer;
  token: string;
  stagingDir: string;
  pgdata: string;
  /** KOSHA_BACKUP_RETAIN_FULL — delete-retain count after each successful push. */
  retainFull: number;
  /** Brain-superuser PG* env for backup-push (PG18 restricts pg_backup_start/stop
   *  to superusers; the replicator role has no database). Prod builds it from
   *  KOSHA_DSN; tests inject a stub so the superuser path is not exercised. */
  pushEnv?: Record<string, string>;
  /** wal-g runner; injectable for tests. `env` merges into the spawn env. */
  run: (args: string[], env?: Record<string, string>) => Promise<string>;
  log: (line: string) => void;
}

/** Validation/config errors surface as 400; wal-g failures as 502. */
export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function defaultRun(args: string[], env?: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    // PG*, WALG_* come from the container env; destination/brain env merged by callers.
    const child = spawn("wal-g", args, { env: { ...process.env, ...env } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d));
    child.stderr.on("data", (d: Buffer) => (err += d));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(out) : reject(new HttpError(502, `wal-g ${args[0]} exited ${code}: ${(err || out).trim()}`)),
    );
  });
}

/** Brain-superuser PG* env parsed from KOSHA_DSN (sidecar env). PG18 restricts
 *  pg_backup_start/stop to superusers and the replicator role has no database,
 *  so backup-push must connect as brain. */
function brainPgEnv(): Record<string, string> {
  const dsn = process.env.KOSHA_DSN;
  if (!dsn) throw new Error("KOSHA_DSN missing in sidecar env");
  const m = dsn.match(/^postgres(?:ql)?:\/\/([^:]+):([^@]+)@([^:/]+):(\d+)\/(\S+)/);
  if (!m) throw new Error("KOSHA_DSN is not a postgres URL");
  return { PGHOST: m[3], PGPORT: m[4], PGUSER: m[1], PGPASSWORD: m[2], PGDATABASE: m[5] };
}

export function parseRestoreBody(text: string): RestoreRequest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new HttpError(400, "restore body must be JSON");
  }
  const b = (raw ?? {}) as Record<string, unknown>;
  const req: RestoreRequest = {};
  if (b.backup !== undefined) {
    if (typeof b.backup !== "string" || !b.backup) throw new HttpError(400, "backup must be a non-empty string");
    req.backup = b.backup;
  }
  if (b.recoveryTargetTime !== undefined) {
    if (typeof b.recoveryTargetTime !== "string" || Number.isNaN(Date.parse(b.recoveryTargetTime))) {
      throw new HttpError(400, "recoveryTargetTime must be an ISO timestamp");
    }
    req.recoveryTargetTime = b.recoveryTargetTime;
  }
  if (b.recoveryTargetLsn !== undefined) {
    if (typeof b.recoveryTargetLsn !== "string" || !/^[0-9A-Fa-f]+\/[0-9A-Fa-f]{8}$/.test(b.recoveryTargetLsn)) {
      throw new HttpError(400, 'recoveryTargetLsn must be hex "hi/lo" like 0/16B6C40');
    }
    req.recoveryTargetLsn = b.recoveryTargetLsn;
  }
  if (req.recoveryTargetTime && req.recoveryTargetLsn) {
    throw new HttpError(400, "give at most one recovery target (time or lsn)");
  }
  return req;
}

/** DR override: operator's offline copy of the master key + encrypted destination blob. */
function parseDrOverride(text: string): { secretsKey: string; destinationBlob: string } | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined; // parseRestoreBody reports the real error
  }
  const dr = (raw as Record<string, unknown>)?.dr;
  if (dr === undefined) return undefined;
  const d = dr as Record<string, unknown>;
  if (typeof d?.secretsKey !== "string" || !/^[0-9a-fA-F]{64}$/.test(d.secretsKey)) {
    throw new HttpError(400, "dr.secretsKey must be 64 hex chars");
  }
  if (typeof d?.destinationBlob !== "string" || !d.destinationBlob) {
    throw new HttpError(400, "dr.destinationBlob must be a non-empty string");
  }
  return { secretsKey: d.secretsKey, destinationBlob: d.destinationBlob };
}

function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (d: Buffer) => {
      body += d;
      if (body.length > limit) {
        reject(new HttpError(400, "body too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

async function resolveDestination(deps: ApiDeps, dr?: { secretsKey: string; destinationBlob: string }): Promise<Record<string, string>> {
  if (dr) {
    const key = Buffer.from(dr.secretsKey, "hex");
    let json: string;
    try {
      json = decryptSecret(key, dr.destinationBlob);
    } catch {
      throw new HttpError(400, "dr.destinationBlob did not decrypt with dr.secretsKey");
    }
    try {
      return buildWalgEnv(parseDestination(json));
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
  }
  const blob = await getSecret(deps.db, deps.secretsKey, "backup.destination");
  if (!blob) {
    throw new HttpError(400, 'secret "backup.destination" not set — store it with `npm run sources -- store-key --name backup.destination --file <json>`');
  }
  try {
    return buildWalgEnv(parseDestination(blob));
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
}

export function createApiServer(deps: ApiDeps): Server {
  return createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    try {
      const provided = Buffer.from((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
      const expected = Buffer.from(deps.token);
      if (!deps.token || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        return send(401, { error: "unauthorized" });
      }
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      if (req.method === "GET" && path === "/backups") {
        const env = await resolveDestination(deps);
        const out = await deps.run(["backup-list", "--json"], env);
        return send(200, JSON.parse(out));
      }
      if (req.method === "POST" && path === "/backups") {
        const env = await resolveDestination(deps);
        // backup-push connects as the brain superuser (not the replicator) and
        // points at the real PGDATA of the pg18 image.
        await deps.run(["backup-push", deps.pgdata], { ...(deps.pushEnv ?? brainPgEnv()), PGDATA: deps.pgdata });
        if (deps.retainFull > 0) await deps.run(["delete", "retain", "FULL", String(deps.retainFull), "--confirm"], env);
        return send(200, { ok: true });
      }
      if (req.method === "POST" && path === "/restore") {
        const text = await readBody(req);
        const parsed = parseRestoreBody(text);
        const dr = parseDrOverride(text);
        const walgEnv = await resolveDestination(deps, dr);
        const runWithEnv = (args: string[]): Promise<string> =>
          new Promise((resolve, reject) => {
            const child = spawn("wal-g", args, { env: { ...process.env, ...walgEnv } });
            let out = "";
            let err = "";
            child.stdout.on("data", (d: Buffer) => (out += d));
            child.stderr.on("data", (d: Buffer) => (err += d));
            child.on("error", reject);
            child.on("close", (code) =>
              code === 0 ? resolve(out) : reject(new HttpError(502, `wal-g ${args[0]} exited ${code}: ${(err || out).trim()}`)),
            );
          });
        const result = await stageRestore(parsed, walgEnv, {
          run: deps.run === defaultRun ? runWithEnv : deps.run, // tests inject deps.run; prod merges destination env
          stagingDir: deps.stagingDir,
          log: deps.log,
        });
        return send(200, result);
      }
      send(404, { error: "not found" });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      deps.log(`backup api error: ${(err as Error).message}`);
      send(status, { error: (err as Error).message });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The sidecar image carries no settings files; read the DSN from env directly.
  const dsn = process.env.KOSHA_DSN;
  if (!dsn) throw new Error("KOSHA_DSN missing in backup sidecar env");
  const db = createDb(dsn);
  const deps: ApiDeps = {
    db,
    secretsKey: loadSecretsKey(),
    token: process.env.KOSHA_BACKUP_API_TOKEN ?? "",
    stagingDir: process.env.KOSHA_BACKUP_STAGING_DIR ?? "/staging",
    // pg18 image default PGDATA; backup-push targets this directory.
    pgdata: process.env.PGDATA ?? "/var/lib/postgresql/18/docker",
    retainFull: Number(process.env.KOSHA_BACKUP_RETAIN_FULL ?? 7),
    run: defaultRun,
    log: (line) => console.log(`[backup-api] ${line}`),
  };
  const server = createApiServer(deps);
  const port = Number(process.env.KOSHA_BACKUP_PORT ?? 8793);
  server.listen(port, () => deps.log(`listening on ${port}`));
  // RPO keepalive: force a segment switch every interval so an idle DB still
  // ships its WAL tail to wal-receive. This is the sole RPO mechanism —
  // archive_timeout is a no-op with archive_mode=off.
  const keepalive = setInterval(() => {
    db.query("SELECT pg_switch_wal()").catch((err: Error) => deps.log(`keepalive failed: ${err.message}`));
  }, Number(process.env.KOSHA_BACKUP_RPO_MS ?? 300000));
  const shutdown = () => {
    clearInterval(keepalive);
    server.close();
    db.close().finally(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
```

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/backup-api.test.ts`
Expected: PASS (all tests in file).

- [x] **Step 5: Create the destination resolver, sidecar image + entrypoint**

`tests/backup-resolve.test.ts` (failing — `../src/backup/resolve-env` does not exist yet):

```typescript
import { describe, expect, it } from "vitest";
import { formatEnvLines } from "../src/backup/resolve-env";

describe("formatEnvLines", () => {
  it("single-quotes values and escapes embedded single quotes", () => {
    expect(formatEnvLines({ WALG_FILE_PREFIX: "/backups/kosha" })).toBe("WALG_FILE_PREFIX='/backups/kosha'");
    expect(formatEnvLines({ AWS_SECRET_ACCESS_KEY: "a'b" })).toBe("AWS_SECRET_ACCESS_KEY='a'\\''b'");
  });
});
```

`src/backup/resolve-env.ts`:

```typescript
import { pathToFileURL } from "node:url";
import { createDb } from "../db";
import { getSecret, loadSecretsKey } from "../secrets";
import { buildWalgEnv, parseDestination } from "./env";

/** Shell-quoted `KEY='value'` lines for sourcing (single-quote escape). */
export function formatEnvLines(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}='${v.replace(/'/g, "'\\''")}'`)
    .join("\n");
}

/** Decrypt the stored backup.destination secret into WALG_*/AWS_* env. */
export async function resolveDestinationEnv(): Promise<Record<string, string>> {
  const db = createDb(process.env.KOSHA_DSN ?? "");
  try {
    const blob = await getSecret(db, loadSecretsKey(), "backup.destination");
    if (!blob) throw new Error("backup.destination not set");
    return buildWalgEnv(parseDestination(blob));
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(formatEnvLines(await resolveDestinationEnv()) + "\n");
  } catch (err) {
    process.stderr.write(`[resolve-env] ${(err as Error).message}\n`);
    process.exit(1);
  }
}
```

`docker/backup-sidecar/Dockerfile`:

```dockerfile
# Backup sidecar (Phase 8 / E1): node control API + supervised WAL-G streaming.
# The db container stays stock pgvector; this image mounts its volume read-only.
# node:24-trixie-slim (Debian trixie, glibc 2.41) satisfies the wal-g release
# binary (Ubuntu 24.04 / glibc 2.39); node:24-slim (bookworm, glibc 2.36) does not.
FROM node:24-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# Pinned WAL-G release binary (pg build, Ubuntu 24.04 / glibc 2.39).
ADD https://github.com/wal-g/wal-g/releases/download/v3.0.10/wal-g-pg-24.04-amd64 /usr/local/bin/wal-g
RUN echo "481204eec9ca4418be345eea39da8dc6ff9cbcb16c7c259294b50477dc62f377  /usr/local/bin/wal-g" | sha256sum -c - \
 && chmod +x /usr/local/bin/wal-g
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/package-lock.json* ./web/
RUN npm ci
COPY src/ src/
COPY docker/backup-sidecar/entrypoint.sh /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
```

`docker/backup-sidecar/entrypoint.sh` (chmod +x):

```sh
#!/bin/sh
set -u
# WAL streaming runs in a supervised loop; the control API is the foreground
# process so compose restart policy covers the whole container.
(
  while true; do
    # Resolve the destination secret each pass: it may be stored after this
    # container starts, and a miss makes wal-receive exit immediately so the
    # loop retries. (resolve-env.ts emits shell-quoted KEY='value' lines.)
    if node_modules/.bin/tsx src/backup/resolve-env.ts > /tmp/walg.env 2>/dev/null; then
      set -a
      . /tmp/walg.env
      set +a
    fi
    wal-g wal-receive
    echo "[backup-sidecar] wal-receive exited ($?); restarting in 5s"
    sleep 5
  done
) &
exec node_modules/.bin/tsx src/backup/api.ts
```

- [x] **Step 6: Rewrite `docker-compose.yml`**

Full file content (db from Task 2; app/worker gain `KOSHA_DB_REPLICATION_PASSWORD`; new services + volumes):

```yaml
services:
  db:
    image: pgvector/pgvector:0.8.7-pg18-trixie
    # max_slot_wal_keep_size bounds how long a dead sidecar's slot retains WAL
    # before it is invalidated (invalidation => WAL gap => take a fresh base
    # backup; docs/backup.md). RPO is carried by the sidecar keepalive loop,
    # not archive_timeout (a no-op with archive_mode=off).
    command: ["postgres", "-c", "wal_level=replica", "-c", "max_slot_wal_keep_size=2GB"]
    environment:
      POSTGRES_USER: brain
      POSTGRES_PASSWORD: ${KOSHA_DB_PASSWORD:-brain}
      POSTGRES_DB: brain
    volumes:
      - db:/var/lib/postgresql
      - ./docker/db-init:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U brain -d brain"]
      interval: 2s
      timeout: 3s
      retries: 30
  app:
    build: .
    volumes:
      - secrets:/data
    depends_on:
      db:
        condition: service_healthy
    environment:
      KOSHA_DSN: postgres://brain:${KOSHA_DB_PASSWORD:-brain}@db:5432/brain
      KOSHA_DB_REPLICATION_PASSWORD: ${KOSHA_DB_REPLICATION_PASSWORD:-}
      KOSHA_ENDPOINT: ${KOSHA_ENDPOINT:-}
      KOSHA_LLM_MODEL: ${KOSHA_LLM_MODEL:-}
      KOSHA_EMBEDDING_MODEL: ${KOSHA_EMBEDDING_MODEL:-}
      KOSHA_EMBEDDING_DIM: ${KOSHA_EMBEDDING_DIM:-768}
      KOSHA_ALLOWED_DOMAINS: ${KOSHA_ALLOWED_DOMAINS:-}
      KOSHA_SECRETS_KEY: ${KOSHA_SECRETS_KEY:-}
      KOSHA_DECISION_ENDPOINT: ${KOSHA_DECISION_ENDPOINT:-}
      KOSHA_DECISION_TIMEOUT_MS: ${KOSHA_DECISION_TIMEOUT_MS:-}
      KOSHA_ADMIN_EMAILS: ${KOSHA_ADMIN_EMAILS:-}
    ports:
      - "${KOSHA_PORT:-8791}:8791"
  worker:
    build: .
    restart: unless-stopped # a transient DB blip must not kill the loop for good
    depends_on:
      db:
        condition: service_healthy
    environment:
      KOSHA_DSN: postgres://brain:${KOSHA_DB_PASSWORD:-brain}@db:5432/brain
      KOSHA_DB_REPLICATION_PASSWORD: ${KOSHA_DB_REPLICATION_PASSWORD:-}
      KOSHA_ENDPOINT: ${KOSHA_ENDPOINT:-}
      KOSHA_LLM_MODEL: ${KOSHA_LLM_MODEL:-}
      KOSHA_EMBEDDING_MODEL: ${KOSHA_EMBEDDING_MODEL:-}
      KOSHA_EMBEDDING_DIM: ${KOSHA_EMBEDDING_DIM:-768}
      KOSHA_SECRETS_KEY: ${KOSHA_SECRETS_KEY:-}
      KOSHA_DECISION_ENDPOINT: ${KOSHA_DECISION_ENDPOINT:-}
      KOSHA_DECISION_TIMEOUT_MS: ${KOSHA_DECISION_TIMEOUT_MS:-}
      KOSHA_WORKER_INTERVAL_MS: ${KOSHA_WORKER_INTERVAL_MS:-300000}
      # Empty when unset — sessionsAdapter falls back to the default dir, and
      # compose workers should not configure `sessions` sources without also
      # mounting that directory into the container.
      KOSHA_STAGING_DIR: ${KOSHA_STAGING_DIR:-}
    command: ["sh", "-c", "npm run worker"]
  # Backup sidecar (Phase 8 / E1): streams WAL via wal-receive (replication
  # role, never the brain superuser), hosts the token-gated control API.
  # No published port — compose network only.
  backup:
    build:
      context: .
      dockerfile: docker/backup-sidecar/Dockerfile
    restart: unless-stopped
    depends_on:
      db:
        condition: service_healthy
    environment:
      PGHOST: db
      PGPORT: "5432"
      PGUSER: kosha_replicator
      PGPASSWORD: ${KOSHA_DB_REPLICATION_PASSWORD:-}
      # pg18 image default PGDATA (backup-push targets this directory).
      PGDATA: /var/lib/postgresql/18/docker
      WALG_SLOTNAME: walg
      KOSHA_DSN: postgres://brain:${KOSHA_DB_PASSWORD:-brain}@db:5432/brain
      KOSHA_SECRETS_KEY: ${KOSHA_SECRETS_KEY:-}
      KOSHA_BACKUP_API_TOKEN: ${KOSHA_BACKUP_API_TOKEN:-}
      KOSHA_BACKUP_RETAIN_FULL: ${KOSHA_BACKUP_RETAIN_FULL:-7}
      KOSHA_BACKUP_RPO_MS: ${KOSHA_BACKUP_RPO_MS:-300000}
    volumes:
      - db:/var/lib/postgresql:ro
      - backups:/backups
      - backup-staging:/staging
  # Whole-cluster restore target (Phase 8 / E1): idle until the sidecar writes
  # a marker into backup-staging; then fetches the base backup, replays staged
  # WAL to the target, promotes, and serves on its own port for inspection.
  # Cutover is a manual runbook (docs/backup.md).
  db-restore:
    build:
      context: .
      dockerfile: docker/db-restore/Dockerfile
    environment:
      PGDATA: /var/lib/postgresql/data
    ports:
      - "${KOSHA_RESTORE_PORT:-8792}:5432"
    volumes:
      - db_restore:/var/lib/postgresql
      - backups:/backups:ro
      - backup-staging:/staging:ro
volumes:
  db:
  secrets:
  backups:
  backup-staging:
  db_restore:
```

- [x] **Step 7: Add the `backup-api` script**

In `package.json` scripts, after `"sources"`:

```json
    "backup-api": "tsx src/backup/api.ts"
```

- [x] **Step 8: Full suite + typecheck + commit**

Run: `npm test && npm run typecheck`
Expected: green.

```bash
git add src/backup/api.ts src/backup/resolve-env.ts tests/backup-api.test.ts tests/backup-resolve.test.ts docker/backup-sidecar docker-compose.yml package.json
git commit -m "feat(backup): control API + sidecar image + compose wiring (Phase 8 / E1, ZOS-387)"
```

---

### Task 6: db-restore image + compose service

**Files:**
- Create: `docker/db-restore/Dockerfile`, `docker/db-restore/entrypoint.sh`
- Modify: `docker-compose.yml` (already wired in Task 5 — this task only adds the image files; verify the service block exists)

- [x] **Step 1: Create the image**

`docker/db-restore/Dockerfile`:

```dockerfile
# Whole-cluster restore target (Phase 8 / E1). Stock pgvector image + pinned
# WAL-G; the entrypoint waits for the sidecar's marker, restores, and starts
# postgres in recovery. Same base image as the main db service.
FROM pgvector/pgvector:0.8.7-pg18-trixie
ADD https://github.com/wal-g/wal-g/releases/download/v3.0.10/wal-g-pg-24.04-amd64 /usr/local/bin/wal-g
RUN echo "481204eec9ca4418be345eea39da8dc6ff9cbcb16c7c259294b50477dc62f377  /usr/local/bin/wal-g" | sha256sum -c - \
 && chmod +x /usr/local/bin/wal-g
COPY docker/db-restore/entrypoint.sh /usr/local/bin/kosha-db-restore-entrypoint
ENTRYPOINT ["/usr/local/bin/kosha-db-restore-entrypoint"]
```

- [x] **Step 2: Create the entrypoint**

`docker/db-restore/entrypoint.sh` (chmod +x):

```sh
#!/bin/sh
# Whole-cluster restore (Phase 8 / E1). Idle until the sidecar's control API
# writes /staging/restore-request.json (marker) plus handoff files:
#   walg.env                 environment lines for the destination creds (already decrypted)
#   backup-name              backup to fetch (optional; empty = latest)
#   recovery-target-time | recovery-target-lsn   one line each (optional)
# Then: fetch base backup, replay staged WAL to the target, promote, serve.
set -eu
MARKER=/staging/restore-request.json
echo "[db-restore] waiting for restore request ($MARKER)"
while [ ! -f "$MARKER" ]; do sleep 2; done
echo "[db-restore] $(cat "$MARKER")"

set -a
. /staging/walg.env
set +a

BACKUP_NAME="$(cat /staging/backup-name 2>/dev/null || true)"
if [ -n "$BACKUP_NAME" ]; then
  wal-g backup-fetch "$PGDATA" "$BACKUP_NAME"
else
  wal-g backup-fetch "$PGDATA"
fi

if [ -f /staging/recovery-target-time ]; then
  printf "recovery_target_time = '%s'\n" "$(cat /staging/recovery-target-time)" >> "$PGDATA/postgresql.auto.conf"
fi
if [ -f /staging/recovery-target-lsn ]; then
  printf "recovery_target_lsn = '%s'\n" "$(cat /staging/recovery-target-lsn)" >> "$PGDATA/postgresql.auto.conf"
fi
printf "restore_command = 'cp /staging/wal/%%f %%p'\n" >> "$PGDATA/postgresql.auto.conf"
printf "recovery_target_action = 'promote'\n" >> "$PGDATA/postgresql.auto.conf"
touch "$PGDATA/recovery.signal"

exec /usr/local/bin/docker-entrypoint.sh postgres
```

- [x] **Step 3: Verify compose wiring + build both images**

Confirm the `db-restore` service block from Task 5 is present in `docker-compose.yml` (build context `.` + dockerfile `docker/db-restore/Dockerfile`, port `${KOSHA_RESTORE_PORT:-8792}:5432`, volumes `db_restore:/var/lib/postgresql`, `backups:/backups:ro`, `backup-staging:/staging:ro`).

Run: `docker compose build backup db-restore`
Expected: both images build; the sha256 check passes for the wal-g binary in each.

- [x] **Step 4: Commit**

```bash
git add docker/db-restore
git commit -m "feat(backup): db-restore image (Phase 8 / E1, ZOS-387)"
```

---

### Task 7: Drill script + docs

**Files:**
- Create: `scripts/backup-drill.sh`, `docs/backup.md`
- Modify: `CONTEXT.md` (append section), `docs/setup.md` (pointer)

- [x] **Step 1: Create the drill script**

`scripts/backup-drill.sh` (chmod +x) — the Done criterion. Run from the repo root with the compose stack up (`docker compose up -d db backup`) and `KOSHA_BACKUP_API_TOKEN` + `KOSHA_SECRETS_KEY` + `KOSHA_DB_REPLICATION_PASSWORD` exported in the shell:

```bash
#!/usr/bin/env bash
# Phase 8 / E1 backup drill: seed -> backup -> mutate -> restore -> verify.
# Full-restore leg verifies seeded + mutated rows; PITR leg verifies a target
# before the last mutation excludes it. Exits non-zero on any failure.
set -euo pipefail
cd "$(dirname "$0")/.."

TOKEN="${KOSHA_BACKUP_API_TOKEN?}"
DB_PASS="${KOSHA_DB_PASSWORD:-brain}"
PSQL="docker compose exec -T db psql -U brain -d brain -v ON_ERROR_STOP=1 -tA"
RESTORE_PSQL="docker compose exec -T db-restore psql -U brain -d brain -v ON_ERROR_STOP=1 -tA"

sidecar() { # sidecar '<node fetch expression, resolves to body text>'
  docker compose exec -T backup node --input-type=module -e "$1"
}
api() { # api <METHOD> <PATH> [body]
  local method="$1" path="$2" body="${3:-}"
  sidecar "
    const res = await fetch('http://localhost:8793${path}', {
      method: '${method}',
      headers: { authorization: 'Bearer ${TOKEN}', 'content-type': 'application/json' },
      ${body:+body: JSON.stringify(${body}),}
    });
    process.stdout.write(await res.text());
    if (!res.ok) process.exit(1);
  "
}
pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1" >&2; exit 1; }

echo "== drill: preflight"
$PSQL -c "SELECT 1" >/dev/null || fail "db not reachable"
sidecar "const r = await fetch('http://localhost:8793/backups', { headers: { authorization: 'Bearer ${TOKEN}' } }); if (r.status !== 200) process.exit(1);" \
  || fail "sidecar API not healthy (is KOSHA_BACKUP_API_TOKEN set?)"
pass "preflight"

echo "== drill: destination secret (file type, /backups/kosha-drill)"
DEST_JSON='{"type":"file","prefix":"/backups/kosha-drill"}'
printf '%s' "$DEST_JSON" > /tmp/kosha-drill-dest.json
docker compose cp /tmp/kosha-drill-dest.json app:/tmp/kosha-drill-dest.json
docker compose exec -T app npm run sources -- store-key --name backup.destination --file /tmp/kosha-drill-dest.json \
  || fail "could not store backup.destination"
pass "destination secret"

echo "== drill: seed + backup"
$PSQL -c "CREATE TABLE IF NOT EXISTS drill (id int); DELETE FROM drill; INSERT INTO drill VALUES (1);"
# Two switches complete the current segment so wal-receive has a full one to ship.
$PSQL -c "SELECT pg_switch_wal(); SELECT pg_switch_wal();" >/dev/null
sleep 3
api POST /backups >/dev/null || fail "POST /backups failed"
pass "seed + backup"

echo "== drill: mutate + full restore"
$PSQL -c "INSERT INTO drill VALUES (2);"
$PSQL -c "SELECT pg_switch_wal();" >/dev/null
# shortcut: fixed sleep; wal-receive uploads the switched segment within a
# second on a file destination — poll the destination if this ever flakes.
sleep 5
api POST /restore '{}' >/dev/null || fail "POST /restore failed"

docker compose up -d db-restore >/dev/null
# Wait for the restored cluster to accept queries (promote after recovery).
for i in $(seq 1 60); do
  docker compose exec -T db-restore pg_isready -U brain -d brain >/dev/null 2>&1 && break
  sleep 2
  [ "$i" = 60 ] && fail "db-restore did not come up"
done
COUNT=$($RESTORE_PSQL -c "SELECT count(*) FROM drill;")
[ "$COUNT" = 2 ] || fail "full restore: expected 2 rows, got $COUNT"
pass "full restore (seed + mutate visible)"

echo "== drill: PITR leg (target before mutation 3)"
docker compose rm -sf db-restore >/dev/null 2>&1 || true
docker volume rm $(docker volume ls -q --filter "name=db_restore") >/dev/null 2>&1 || true
TARGET=$($PSQL -c "SELECT now();")
$PSQL -c "INSERT INTO drill VALUES (3);"
$PSQL -c "SELECT pg_switch_wal();" >/dev/null
sleep 5 # see full-restore leg: wait for wal-receive to ship the switched segment
api POST /restore "{\"recoveryTargetTime\":\"${TARGET}\"}" >/dev/null || fail "PITR restore request failed"
docker compose up -d db-restore >/dev/null
for i in $(seq 1 60); do
  docker compose exec -T db-restore pg_isready -U brain -d brain >/dev/null 2>&1 && break
  sleep 2
  [ "$i" = 60 ] && fail "db-restore (PITR) did not come up"
done
COUNT=$($RESTORE_PSQL -c "SELECT count(*) FROM drill;")
[ "$COUNT" = 2 ] || fail "PITR restore: expected 2 rows (mutation 3 excluded), got $COUNT"
pass "PITR restore (target honored)"

echo "== drill: cleanup"
docker compose rm -sf db-restore >/dev/null 2>&1 || true
docker volume rm $(docker volume ls -q --filter "name=db_restore") >/dev/null 2>&1 || true
echo "DRILL PASS"
```

- [x] **Step 2: Create `docs/backup.md`**

````markdown
# Backup / restore (Phase 8 / E1)

WAL-G sidecar (`backup` service) streams WAL over a replication connection;
a token-gated control API triggers on-demand base backups and PITR staging;
`db-restore` restores a whole cluster to any point and exposes it on port
8792 for inspection. Cutover is manual (§Cutover). The dashboard (Phase 9)
must never trigger anything that destroys live data.

## Setup

Fresh volumes need nothing: `docker/db-init/10-replication-hba.sh` adds the
replication pg_hba entry, and the app's startup migrate creates the role.

Existing volumes, once (runbook):

```bash
# 1. replication role (app restart also runs this via npm run migrate)
KOSHA_DB_REPLICATION_PASSWORD='<pw>' npm run migrate
# 2. pg_hba entry + reload
docker compose exec db sh -c 'grep -q "host replication kosha_replicator" "$PGDATA/pg_hba.conf" || echo "host replication kosha_replicator all scram-sha-256" >> "$PGDATA/pg_hba.conf"'
docker compose exec db psql -U brain -d brain -c "SELECT pg_reload_conf();"
# 3. destination secret (encrypted via D0; file or s3 shape below).
#    Needs KOSHA_SECRETS_KEY + KOSHA_DSN exported, or run inside the app
#    container: docker compose exec -T app npm run sources -- store-key ...
echo '{"type":"file","prefix":"/backups/kosha"}' > /tmp/dest.json
npm run sources -- store-key --name backup.destination --file /tmp/dest.json
```

Destination shapes (D0 secret `backup.destination`):
`{"type":"file","prefix":"/backups/kosha"}` or
`{"type":"s3","prefix":"s3://bucket/kosha","accessKeyId":"...","secretAccessKey":"...","endpoint":"https://...","forcePathStyle":true}`
(endpoint/forcePathStyle optional). The sidecar mounts the `backups` volume at
`/backups`; a `file` prefix must live under it.

Required env: `KOSHA_DB_REPLICATION_PASSWORD`, `KOSHA_BACKUP_API_TOKEN`,
`KOSHA_SECRETS_KEY`. Optional: `KOSHA_BACKUP_RETAIN_FULL` (default 7),
`KOSHA_BACKUP_RPO_MS` (default 300000), `KOSHA_RESTORE_PORT` (default 8792).

## RPO and retention

RPO target: **≤ 5 minutes**. The sidecar's control API runs `pg_switch_wal()`
every `KOSHA_BACKUP_RPO_MS` (idle-safe) — the sole RPO mechanism; `wal-receive`
ships completed segments. `archive_mode` stays off (so `archive_timeout` is a
no-op) — WAL never goes through archive_command.

`max_slot_wal_keep_size=2GB` bounds slot retention: if the sidecar is down
long enough that the `walg` slot is invalidated, the replication stream has a
**WAL gap** — take a fresh base backup (`POST /backups`) after fixing it.

Retention: after every successful `POST /backups`, the sidecar runs
`wal-g delete retain FULL <KOSHA_BACKUP_RETAIN_FULL> --confirm`. Bucket
lifecycle rules (if any) are the operator's call.

## Backups (on-demand)

The control API has no published port; reach it from the compose network or
via `docker compose exec backup node …` (token-gated):

```bash
docker compose exec -T backup node --input-type=module -e "
  const r = await fetch('http://localhost:8793/backups', { method: 'POST', headers: { authorization: 'Bearer '"$KOSHA_BACKUP_API_TOKEN"' } });
  console.log(r.status, await r.text());"
# GET /backups lists backups; POST /restore body: {} | {"backup":"base_..."} |
# {"recoveryTargetTime":"<ISO>"} | {"recoveryTargetLsn":"0/16B6C40"}
```

## Restore recipe

1. `POST /restore` with the target (or `{}` for full recovery). The sidecar
   stages WAL from the backup's start segment into `backup-staging` and
   writes the marker last.
2. `db-restore` (idle until the marker) fetches the base backup, replays
   staged WAL to the target, **promotes**, and serves on
   `${KOSHA_RESTORE_PORT:-8792}`.
3. Inspect: `docker compose exec db-restore psql -U brain -d brain …`.
4. Between restores: `docker compose rm -sf db-restore && docker volume rm
   $(docker volume ls -q --filter name=db_restore)` (backup-fetch needs an
   empty datadir). The sidecar clears the marker + target files on every
   `POST /restore`, so a recreated db-restore never fires on a stale request.

PITR granularity is the **whole cluster** — restoring into the live database
is not the product (locked decision, roadmap rev 7).

## Disaster recovery

Normal path: the sidecar decrypts `backup.destination` via D0. If the DB is
gone (D0 with it), use the pre-stated exception: an **offline copy of the
master key + the encrypted destination blob** (`psql -c "SELECT blob FROM
secrets WHERE name='backup.destination'"` + `KOSHA_SECRETS_KEY`), submitted
as a DR override:

```json
{"dr":{"secretsKey":"<64 hex>","destinationBlob":"<blob>"}}
```

The sidecar decrypts the blob with that key and proceeds as normal.

## Cutover runbook (manual)

1. Drill/verify the restore instance on 8792 (rows present, target honored).
2. Freeze writes (stop `app` + `worker`), trigger a final `POST /backups`
   only if you want a newer base; otherwise restore to the desired target.
3. Point `KOSHA_DSN` for `app`/`worker` at the restore instance (host port
   8792), restart them. The restore instance has already promoted.
4. Decommission the old db volume deliberately — never from the dashboard.

## Drill

`scripts/backup-drill.sh` (seed → backup → mutate → restore → verify, plus a
PITR leg) is the E1 Done criterion. Run it per §Setup with the stack up;
expected output ends with `DRILL PASS`.

## Limits

- Single timeline (no standby promotion before backup).
- File-destination prefix must be a path inside the sidecar's `backups`
  volume; `db-restore` mounts the same volume read-only at the same path.
- The sidecar reads the db volume read-only; if a future WAL-G release needs
  write access to PGDATA during backup-push, revisit the mount (drill covers
  the current behavior).
````

- [x] **Step 3: Update `CONTEXT.md` and `docs/setup.md`**

Append to `CONTEXT.md` (after the Backfill section):

```markdown
## Backup (Phase 8 / E1)

- Sidecar isolation: `backup` service (docker/backup-sidecar) streams WAL via
  `wal-g wal-receive` (replication role `kosha_replicator`, never brain);
  control API on port 8793, compose-network only, bearer
  `KOSHA_BACKUP_API_TOKEN`. db volume mounted read-only.
- `db-restore` service restores whole-cluster to any point (marker + handoff
  in `backup-staging` volume), promotes, serves on `${KOSHA_RESTORE_PORT:-8792}`.
  Cutover is manual: docs/backup.md.
- Volumes: `backups` (destination; `file` prefix must be under /backups),
  `backup-staging` (sidecar rw, db-restore ro), `db_restore`.
- Env: `KOSHA_DB_REPLICATION_PASSWORD` (migrate creates the role; pg_hba via
  docker/db-init on fresh volumes, runbook otherwise), `KOSHA_BACKUP_API_TOKEN`,
  `KOSHA_BACKUP_RETAIN_FULL` (7), `KOSHA_BACKUP_RPO_MS` (300000).
- Destination secret: D0 `backup.destination` (`{"type":"file"|"s3",…}`),
  stored via `npm run sources -- store-key`. DR: offline master key + blob
  as `{"dr":{…}}` override. Runbook + drill: docs/backup.md,
  scripts/backup-drill.sh.
```

In `docs/setup.md`, append at the end:

```markdown
## 5. Backup / restore

See [docs/backup.md](backup.md): sidecar WAL streaming, on-demand backups via
the control API, whole-cluster PITR restore, DR + cutover runbooks, drill.
```

- [x] **Step 4: Commit**

```bash
git add scripts/backup-drill.sh docs/backup.md CONTEXT.md docs/setup.md
git commit -m "docs(backup): restore recipe, DR/cutover runbook, drill script (Phase 8 / E1, ZOS-387)"
```

---

### Task 8: Full green + handoff

**Files:** none (this plan file's checkboxes).

- [x] **Step 1: Full suite + typecheck**

Run: `npm test && npm run typecheck`
Expected: root vitest + web vitest green (baseline 312 root tests + new: backup-wal 7, backup-env 5, backup-resolve 1, backup-restore 7, backup-api 8, migrate +3); both typechecks clean.

- [x] **Step 2: Run the drill (if Docker is available in the execution environment)**

```bash
export KOSHA_DB_REPLICATION_PASSWORD='<pw>' KOSHA_BACKUP_API_TOKEN='<token>' KOSHA_SECRETS_KEY="$(openssl rand -hex 32)"
docker compose up -d --build db backup app
bash scripts/backup-drill.sh
```

Expected: ends with `DRILL PASS`. If Docker is unavailable in the execution environment, skip and carry the drill into §Manual verification (post-deploy) — do not mark the ticket Done without it.

- [x] **Step 3: Commit the plan's own checkboxes**

```bash
sed -i 's/^- \[ \] /- [x] /' docs/superpowers/plans/2026-12-20-kosha-growth-roadmap-phase-8-backup-subsystem.md
git add docs/superpowers/plans/2026-12-20-kosha-growth-roadmap-phase-8-backup-subsystem.md
git commit -m "docs: tick Phase 8 plan checkboxes"
```

- [x] **Step 4: Push + PR (do NOT merge without Arjun's explicit go-ahead)**

```bash
git push -u origin phase-8-backup-subsystem
gh pr create --repo zosmaai/kosha --title "Phase 8: Backup subsystem (E1)" --body "<summary: files, test counts, drill result, ticket ref ZOS-387>"
```

- [ ] **Step 5: After review rounds fix Critical/Important findings, then merge on go-ahead**

Merge commit convention: `gh pr merge N --merge`, then `git pull --ff-only` on the main checkout.

- [ ] **Step 6: Close out (do NOT skip)**

Mark ZOS-387 **Done** in Linear with a comment citing the merge commit + test counts + drill result. It was moved to In Progress at plan time; Phase 9 tickets (ZOS-388/389) stay Backlog.

---

## Manual verification (after deploy, not unit-testable)

1. `docker compose up -d` on the deploy host with the new env keys; `docker compose exec db psql -U brain -d brain -c "\du kosha_replicator"` shows the REPLICATION attribute; `pg_hba.conf` contains the replication entry.
2. Store a destination secret; `POST /backups` succeeds; `GET /backups` lists it; destination (file prefix or bucket) contains the backup.
3. After ~6 minutes of idle, the sidecar's keepalive has switched segments (the destination's `wal_005/` dir grows without traffic).
4. Run `scripts/backup-drill.sh` end-to-end → `DRILL PASS` (full-restore leg + PITR leg).
5. `POST /restore` with a `recoveryTargetTime` before a known mutation; the 8792 instance serves queries and excludes the mutation.
6. Kill the sidecar for > `max_slot_wal_keep_size` worth of WAL (synthetic), confirm the documented slot-invalidation → fresh-base-backup path in the logs.

## Out of scope (deliberate)

- Scheduled backups + backup UI (Phase 9 / E2 — consumes this API).
- Import/export (Phase 9 / E3).
- Cutover automation; dashboard must never destroy live data (locked decision).
- Restore into the live database (whole-cluster restore is the product).
- Timeline tracking beyond the single-timeline assumption.
