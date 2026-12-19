import { createHash } from "node:crypto";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nextWalName, walSegmentForLsn } from "./wal";
import { formatEnvLines } from "./resolve-env";

/** Not-found-class wal-fetch failure = end of the shipped range. Pinned to
 *  wal-g v3.0.10 (docker/backup-sidecar/Dockerfile): fs and S3 backends both
 *  surface the miss as "Archive '<name>' does not exist." with exit 74 — the
 *  lower-level ENOENT/NoSuchKey text never reaches stderr. Anything else
 *  (timeouts, resets, auth, storage errors) is transient and must NOT be read
 *  as end-of-range — that would silently truncate the WAL.
 *  Bump the Dockerfile pin -> re-verify the miss string against the new binary. */
function isWalFetchMiss(msg: string): boolean {
  return /archive .* does not exist|\bexited 74\b|\bexit code 74\b/i.test(msg);
}

/** Validation/config errors surface as 400; wal-g failures as 502. */
export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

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

/** Per-request handoff files db-restore reads. Cleared at the top of every
 *  staging pass and by POST /restore before body validation, so a request
 *  that fails half-way never leaves a stale marker for a recreated
 *  db-restore to fire on. */
const HANDOFF_FILES = ["restore-request.json", "restore-request.json.tmp", "recovery-target-time", "recovery-target-lsn", "backup-name"];

export async function clearHandoffFiles(stagingDir: string): Promise<void> {
  await Promise.all(HANDOFF_FILES.map((f) => rm(join(stagingDir, f), { force: true })));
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
  await clearHandoffFiles(deps.stagingDir);
  const listing = JSON.parse(await deps.run(["backup-list", "--detail", "--json"])) as BackupListEntry[];
  if (!Array.isArray(listing) || listing.length === 0) {
    throw new Error("no backups in destination — run a backup first (POST /backups)");
  }
  // backup-list ordering is not guaranteed; pick the entry with the max time.
  const sorted = [...listing].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  const pick = req.backup
    ? listing.find((b) => b.backup_name === req.backup)
    : sorted[sorted.length - 1];
  if (!pick) throw new Error(`backup "${req.backup}" not found in destination`);

  const startSeg = startSegmentOf(pick);
  const walDir = join(deps.stagingDir, "wal");
  // Staged WAL belongs to one destination: wipe it when the fingerprint is
  // absent or differs (unknown provenance counts as changed), or recovery
  // would replay another destination's WAL.
  const fpFile = join(walDir, ".dest");
  const fp = createHash("sha256").update(JSON.stringify(walgEnv)).digest("hex");
  let knownFp: string | null = null;
  try {
    knownFp = await readFile(fpFile, "utf8");
  } catch {
    /* no fingerprint yet */
  }
  if (knownFp !== fp) {
    await rm(walDir, { recursive: true, force: true });
  }
  await mkdir(walDir, { recursive: true });

  // Probe-fetch from the start segment until the first miss (a missing segment
  // ends the shipped range). Segments beyond a recovery target are harmless —
  // postgres stops at the target. Fetch to .tmp then rename: a half-written
  // segment must never be picked up by restore_command.
  let staged = 0;
  for (let name = startSeg; ; name = nextWalName(name)) {
    const dest = join(walDir, name);
    try {
      await access(dest);
    } catch {
      const tmp = `${dest}.tmp`;
      try {
        await deps.run(["wal-fetch", name, tmp]);
        await rename(tmp, dest);
      } catch (err) {
        await rm(tmp, { force: true });
        const msg = (err as Error).message;
        if (isWalFetchMiss(msg)) break; // miss = end of shipped WAL
        // Fail closed: a transient/storage failure mid-loop must 502 BEFORE
        // any handoff file is written — treating it as end-of-range would
        // silently truncate the WAL and corrupt recovery.
        throw new HttpError(
          502,
          `wal-fetch of segment ${name} failed mid-restore: ${msg} — aborting restore; no handoff files written`,
        );
      }
    }
    staged++;
  }
  if (staged === 0) {
    // The start segment is not in the destination. This also happens when a
    // backup was just taken and its WAL has not shipped yet — say so, or the
    // operator takes an unnecessary fresh base backup.
    throw new HttpError(
      502,
      `no WAL available for backup ${pick.backup_name} from segment ${startSeg} — if a backup was just taken, retry after WAL ships; otherwise WAL gap; take a fresh base backup`,
    );
  }

  await writeFile(fpFile, fp);
  await writeFile(join(deps.stagingDir, "walg.env"), formatEnvLines(walgEnv) + "\n");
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