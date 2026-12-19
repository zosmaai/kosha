import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { pathToFileURL } from "node:url";
import { createDb } from "../db";
import { decryptSecret, getSecret, loadSecretsKey } from "../secrets";
import { buildWalgEnv, parseDestination } from "./env";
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

/** wal-g children get an allowlisted env (PATH, HOME, TMPDIR, and the PG,
 *  WALG_, AWS_ families), never the sidecar's KOSHA_SECRETS_KEY / API token
 *  / DSN. */
function walSpawnEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = { ...extra };
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (k === "PATH" || k === "HOME" || k === "TMPDIR" || k.startsWith("PG") || k.startsWith("WALG_") || k.startsWith("AWS_")) {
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
      if (req.method === "POST" && path === "/restore") {
        // Clear handoff files before validation: a request that fails here
        // must not leave a stale marker for a recreated db-restore to fire on.
        await clearHandoffFiles(deps.stagingDir);
        const text = await readBody(req);
        const parsed = parseRestoreBody(text);
        const dr = parseDrOverride(text);
        const walgEnv = await resolveDestination(deps, dr);
        const runWithEnv = (args: string[]): Promise<string> =>
          new Promise((resolve, reject) => {
            const child = spawn("wal-g", args, { env: walSpawnEnv(walgEnv) });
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
  const shutdown = () => {
    clearInterval(keepalive);
    server.close();
    db.close().finally(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}