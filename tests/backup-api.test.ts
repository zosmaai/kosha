import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../src/secrets";
import { backupDue, createApiServer, parseRestoreBody, startBackupScheduler, walSpawnEnv, type ApiDeps } from "../src/backup/api";
import { FakeDb } from "./fakes";

const KEY = Buffer.from("a".repeat(64), "hex");
const BLOB = encryptSecret(KEY, JSON.stringify({ type: "file", prefix: "/backups/kosha" }));

let dir: string;
let calls: string[][];
let envs: (Record<string, string> | undefined)[];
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
    run: async (args, env) => {
      calls.push(args);
      envs.push(env);
      if (args[0] === "backup-list") {
        return args.includes("--detail")
          ? JSON.stringify([{ backup_name: "base_x", time: "2026-12-20T00:00:00Z", start_lsn: "0/1000000" }])
          : JSON.stringify([{ backup_name: "base_x", time: "2026-12-20T00:00:00Z" }]);
      }
      if (args[0] === "wal-fetch") {
        // Only the start segment exists in the fake destination; anything else
        // is a miss in the real wal-g v3.0.10 shape (defaultRun wraps stderr
        // as "wal-g <cmd> exited 74: <stderr>").
        if (args[1] !== "000000010000000000000001") {
          throw new Error(
            `wal-g wal-fetch exited 74: ERROR: 2026-12-20 02:02:11.798005 Archive '${args[1]}' does not exist.`,
          );
        }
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
  envs = [];
  server = createApiServer(deps());
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("walSpawnEnv", () => {
  it("allowlists PG*/WALG_*/AWS_/PATH/HOME/TMPDIR/TLS/proxy vars and never leaks KOSHA_* secrets", () => {
    const prev: Record<string, string | undefined> = {};
    const set = (k: string, v: string) => {
      prev[k] = process.env[k];
      process.env[k] = v;
    };
    try {
      set("KOSHA_SECRETS_KEY", "s3cr3t");
      set("KOSHA_BACKUP_API_TOKEN", "tok3n");
      set("KOSHA_DSN", "postgres://secret@db/brain");
      set("PGHOST", "db");
      set("WALG_FILE_PREFIX", "/backups/from-process");
      set("AWS_ACCESS_KEY_ID", "ak");
      set("PATH", "/usr/bin");
      set("HOME", "/root");
      set("TMPDIR", "/tmp");
      set("SSL_CERT_FILE", "/certs/ca.pem");
      set("SSL_CERT_DIR", "/certs/dir");
      set("HTTP_PROXY", "http://proxy:3128");
      set("http_proxy", "http://proxy:3128");
      set("HTTPS_PROXY", "http://proxy:3128");
      set("https_proxy", "http://proxy:3128");
      set("NO_PROXY", "localhost");
      set("no_proxy", "localhost");
      // extra (destination) env wins over process env.
      const env = walSpawnEnv({ WALG_FILE_PREFIX: "/backups/override" });
      expect(env.WALG_FILE_PREFIX).toBe("/backups/override");
      expect(env.PGHOST).toBe("db");
      expect(env.AWS_ACCESS_KEY_ID).toBe("ak");
      expect(env.PATH).toBe("/usr/bin");
      expect(env.HOME).toBe("/root");
      expect(env.TMPDIR).toBe("/tmp");
      expect(env.SSL_CERT_FILE).toBe("/certs/ca.pem");
      expect(env.SSL_CERT_DIR).toBe("/certs/dir");
      expect(env.HTTP_PROXY).toBe("http://proxy:3128");
      expect(env.http_proxy).toBe("http://proxy:3128");
      expect(env.HTTPS_PROXY).toBe("http://proxy:3128");
      expect(env.https_proxy).toBe("http://proxy:3128");
      expect(env.NO_PROXY).toBe("localhost");
      expect(env.no_proxy).toBe("localhost");
      expect(env.KOSHA_SECRETS_KEY).toBeUndefined();
      expect(env.KOSHA_BACKUP_API_TOKEN).toBeUndefined();
      expect(env.KOSHA_DSN).toBeUndefined();
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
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
    // backup-push must receive the destination env (WALG_*), not just the
    // compose PG* env (which runs it as kosha_replicator, never brain).
    expect(envs[0]?.WALG_FILE_PREFIX).toBe("/backups/kosha");
    expect(envs[0]?.PGDATA).toBe("/var/lib/postgresql/18/docker");
  });

  it("POST /backups keeps 200 with retainError when delete retain fails after a successful push", async () => {
    await new Promise<void>((r) => server.close(() => r())); // close the beforeEach server first
    server = createApiServer(
      deps({
        run: async (args) => {
          calls.push(args);
          if (args[0] === "delete") throw new Error("retain boom");
          return "";
        },
      }),
    );
    await new Promise<void>((r) => server.listen(0, r));
    const addr = server.address();
    const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const res = await fetch(`${url}/backups`, { method: "POST", headers: { authorization: "Bearer test-token" } });
    expect(res.status).toBe(200);
    // A 502 here would make the caller retry and duplicate the base backup.
    expect(await res.json()).toEqual({ ok: true, retainError: "retain boom" });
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
    // Every wal-g call must receive the destination env (WALG_*), not just the
    // sidecar's own — a regression back to `run: deps.run` would drop it.
    expect(envs.length).toBeGreaterThan(0);
    expect(envs.every((e) => e?.WALG_FILE_PREFIX === "/backups/kosha")).toBe(true);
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

  it("POST /restore clears stale handoff files before validating the body", async () => {
    await writeFile(join(dir, "restore-request.json"), JSON.stringify({ backup: "old" }));
    const res = await fetch(`${base}/restore`, {
      method: "POST",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: "nope", // invalid JSON -> 400 after the clear
    });
    expect(res.status).toBe(400);
    await expect(readFile(join(dir, "restore-request.json"), "utf8")).rejects.toThrow();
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
    expect(((await res.json()) as { error?: string }).error).toMatch(/backup.destination/);
  });
});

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

  it("startBackupScheduler advances the cursor on failure — retry waits for the next matching minute", async () => {
    vi.useFakeTimers();
    try {
      let now = new Date(2026, 11, 20, 3, 58, 0);
      const db = new FakeDb((sql) =>
        sql.includes("FROM secrets")
          ? [{ blob: BLOB }]
          : sql.includes("FROM settings")
            ? [{ key: "backup.schedule", value: "0 4 * * *" }]
            : [],
      );
      let attempts = 0;
      const d = deps({
        db,
        run: async (args) => {
          if (args[0] === "backup-push") {
            attempts += 1;
            if (attempts > 1) throw new Error("destination unreachable"); // first push succeeds
          }
          return "";
        },
      });
      const stop = startBackupScheduler(d, { intervalMs: 60_000, now: () => now });
      now = new Date(2026, 11, 20, 3, 59, 0);
      await vi.advanceTimersByTimeAsync(60_000); // tick 03:59: first tick fires (Decision 1), succeeds -> lastRun 03:59
      now = new Date(2026, 11, 20, 4, 0, 0);
      await vi.advanceTimersByTimeAsync(60_000); // tick 04:00: due, fails -> cursor advances to 04:00
      now = new Date(2026, 11, 20, 4, 1, 0);
      await vi.advanceTimersByTimeAsync(60_000); // tick 04:01: (04:00, 04:01] no match -> no retry
      now = new Date(2026, 11, 20, 4, 2, 0);
      await vi.advanceTimersByTimeAsync(60_000); // still no match
      expect(attempts).toBe(2); // one success + one failure, no per-minute retry storm
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("startBackupScheduler retries a failed first-tick push each tick until it lands", async () => {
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
      let attempts = 0;
      const d = deps({
        db,
        run: async (args) => {
          if (args[0] === "backup-push") {
            attempts += 1;
            if (attempts < 2) throw new Error("destination unreachable"); // first push fails
          }
          return "";
        },
      });
      const stop = startBackupScheduler(d, { intervalMs: 60_000, now: () => now });
      await vi.advanceTimersByTimeAsync(60_000); // tick 03:59: first tick fires, fails -> lastRun stays null
      now = new Date(2026, 11, 20, 4, 0, 0);
      await vi.advanceTimersByTimeAsync(60_000); // tick 04:00: lastRun null -> due again, succeeds
      expect(attempts).toBe(2);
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