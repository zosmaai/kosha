import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { pathToFileURL } from "node:url";
import { createDb } from "../db";
import { decryptSecret, getSecret, loadSecretsKey } from "../secrets";
import { buildWalgEnv, parseDestination } from "./env";
import { cronMatchesWindow } from "../schedule";
import { getBackupConfig } from "./config";
import { clearHandoffFiles, HttpError, stageRestore, type RestoreRequest } from "./restore";

export { HttpError };

export interface ApiDeps {
  db: import("../db").Db;
  secretsKey: Buffer;
  token: string;
  stagingDir: string;
  pgdata: string;
  /** KOSHA_BACKUP_RETAIN_FULL — delete-retain count after each successful push. */
  retainFull: number;
  /** wal-g runner; injectable for tests. `env` merges into the spawn env. */
  run: (args: string[], env?: Record<string, string>) => Promise<string>;
  log: (line: string) => void;
}

/** Env vars passed through to wal-g children verbatim (Go's
 *  http.ProxyFromEnvironment / crypto/x509 honor both cases). */
const PASSTHROUGH_VARS = new Set([
  "PATH",
  "HOME",
  "TMPDIR",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
]);

/** wal-g children get an allowlisted env (PATH, HOME, TMPDIR, TLS/proxy vars,
 *  and the PG, WALG_, AWS_ families), never the sidecar's KOSHA_SECRETS_KEY /
 *  API token / DSN. Exported for tests. */
export function walSpawnEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = { ...extra };
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (
      PASSTHROUGH_VARS.has(k) ||
      k.startsWith("PG") ||
      k.startsWith("WALG_") ||
      k.startsWith("AWS_")
    ) {
      env[k] ??= v;
    }
  }
  return env;
}

function defaultRun(args: string[], env?: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    // PG*, WALG_* come from the container env; destination env merged by callers.
    const child = spawn("wal-g", args, { env: walSpawnEnv(env) });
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
    if (typeof b.recoveryTargetLsn !== "string" || !/^[0-9A-Fa-f]+\/[0-9A-Fa-f]{7,8}$/.test(b.recoveryTargetLsn)) {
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
 *  fires at the next matching minute, never immediately. A failed push
 *  advances the cursor to the failed minute, so the retry waits for the next
 *  matching minute instead of re-firing every tick (a first-tick failure
 *  keeps lastRun null and retries each tick until it lands). The cursor is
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
      // A failed window must not re-fire every tick: advance the cursor to
      // the failed minute so the retry waits for the next matching minute.
      if (lastRun !== null) lastRun = nowAt;
    } finally {
      inFlight = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  return () => clearInterval(timer);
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
        return send(200, await runBackupPush(deps));
      }
      if (req.method === "POST" && path === "/restore") {
        // Clear handoff files before validation: a request that fails here
        // must not leave a stale marker for a recreated db-restore to fire on.
        await clearHandoffFiles(deps.stagingDir);
        const text = await readBody(req);
        const parsed = parseRestoreBody(text);
        const dr = parseDrOverride(text);
        const walgEnv = await resolveDestination(deps, dr);
        const result = await stageRestore(parsed, walgEnv, {
          // prod: deps.run is defaultRun, which merges walgEnv into the spawn
          // env via walSpawnEnv; tests inject their own run.
          run: (args) => deps.run(args, walgEnv),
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
  // KOSHA_DSN is only for the D0 secrets read (and the RPO keepalive switch);
  // backup-push itself runs as kosha_replicator via the compose PG* env.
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
  const stopScheduler = startBackupScheduler(deps);
  const shutdown = () => {
    clearInterval(keepalive);
    stopScheduler();
    server.close();
    db.close().finally(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}