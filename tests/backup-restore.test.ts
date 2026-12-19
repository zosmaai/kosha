import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stageRestore, HttpError } from "../src/backup/restore";

// Real wal-g backup-list --detail --json: start_lsn is a decimal uint64 and
// wal_file_name is the 24-char start segment. Fixtures mirror that shape.
const LISTING = JSON.stringify([
  { backup_name: "base_000000010000000000000001", time: "2026-12-20T00:00:00Z", wal_file_name: "000000010000000000000001", start_lsn: 16777216 },
  { backup_name: "base_000000010000000000000005", time: "2026-12-20T01:00:00Z", wal_file_name: "000000010000000000000005", start_lsn: 83886080 },
]);
// Segments the fake destination actually has (wal-fetch succeeds only for these).
const AVAILABLE = new Set(["000000010000000000000001", "000000010000000000000002", "000000010000000000000003"]);

// Real wal-g v3.0.10 end-of-range miss: stderr "ERROR: <ts> Archive '<seg>'
// does not exist." wrapped by defaultRun (api.ts) as "wal-g <cmd> exited 74: <stderr>".
const walMiss = (name: string) =>
  new Error(`wal-g wal-fetch exited 74: ERROR: 2026-12-20 02:02:11.798005 Archive '${name}' does not exist.`);

let dir: string;
let calls: string[][];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kosha-stage-"));
  calls = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

// wal-fetch targets are <walDir>/<name>.tmp (atomic fetch); report the name.
const fetchedNames = (cs: string[][]) =>
  cs.filter((c) => c[0] === "wal-fetch").map((c) => c[1]!.split("/").pop()!.replace(/\.tmp$/, ""));
// fetchedNames strips .tmp, so it would also pass for direct writes — assert
// the atomicity separately: every wal-fetch target ends in .tmp.
const fetchTargets = (cs: string[][]) => cs.filter((c) => c[0] === "wal-fetch").map((c) => c[2]!);

function fakeRun() {
  return async (args: string[]): Promise<string> => {
    calls.push(args);
    if (args[0] === "backup-list") return LISTING;
    if (args[0] === "wal-fetch") {
      const name = args[1];
      if (!AVAILABLE.has(name)) throw walMiss(name);
      const { writeFile } = await import("node:fs/promises");
      await writeFile(args[2], "wal-bytes");
      return "";
    }
    throw new Error(`unexpected wal-g call: ${args.join(" ")}`);
  };
}

describe("stageRestore", () => {
  it("throws 502 when the latest backup's start segment is past the shipped range", async () => {
    const run = fakeRun();
    // latest by time = base_...0005; its start segment ...0005 is not shipped.
    const err = await stageRestore(
      {},
      { WALG_FILE_PREFIX: "/backups/kosha" },
      { run, stagingDir: dir, log: () => {} },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(502);
    expect(err.message).toMatch(
      /no WAL available for backup base_000000010000000000000005 from segment 000000010000000000000005/,
    );
    // staged===0 also happens when WAL has not shipped yet: the message says so.
    expect(err.message).toMatch(/if a backup was just taken, retry after WAL ships/);
    expect(calls.map((c) => c[0])).toEqual(["backup-list", "wal-fetch"]);
    // Nothing is written: no marker, no walg.env, no backup-name.
    await expect(readFile(join(dir, "restore-request.json"), "utf8")).rejects.toThrow();
    await expect(readFile(join(dir, "walg.env"), "utf8")).rejects.toThrow();
    await expect(readFile(join(dir, "backup-name"), "utf8")).rejects.toThrow();
  });

  it("ends the range cleanly on a real wal-g v3.0.10 miss (exit 74, 'does not exist')", async () => {
    const { writeFile } = await import("node:fs/promises");
    const run = async (args: string[]): Promise<string> => {
      calls.push(args);
      if (args[0] === "backup-list") return LISTING;
      if (args[0] === "wal-fetch") {
        if (!AVAILABLE.has(args[1]!)) throw walMiss(args[1]!);
        await writeFile(args[2]!, "wal-bytes");
        return "";
      }
      throw new Error(`unexpected wal-g call: ${args.join(" ")}`);
    };
    const result = await stageRestore(
      { backup: "base_000000010000000000000001" },
      { WALG_FILE_PREFIX: "/backups/kosha" },
      { run, stagingDir: dir, log: () => {} },
    );
    // ...0001-0003 stage; the ...0004 probe misses in the real shape ->
    // range ends, marker written, no 502.
    expect(result.staged).toBe(3);
    const marker = JSON.parse(await readFile(join(dir, "restore-request.json"), "utf8"));
    expect(marker.staged).toBe(3);
  });

  it("propagates non-miss wal-fetch failures as 502 without writing handoff files", async () => {
    const { writeFile } = await import("node:fs/promises");
    // ...0001 fetches fine; ...0002 hits a transient storage error — NOT a
    // miss, so the restore must fail closed instead of stopping the range.
    const run = async (args: string[]): Promise<string> => {
      calls.push(args);
      if (args[0] === "backup-list") return LISTING;
      if (args[0] === "wal-fetch") {
        if (args[1] === "000000010000000000000002") throw new Error("read tcp 10.0.0.5:443: use of closed connection: ECONNRESET");
        if (!AVAILABLE.has(args[1])) throw walMiss(args[1]);
        await writeFile(args[2], "wal-bytes");
        return "";
      }
      throw new Error(`unexpected wal-g call: ${args.join(" ")}`);
    };
    const err = await stageRestore(
      { backup: "base_000000010000000000000001" }, // start segment ...0001 fetches; ...0002 fails mid-loop
      { WALG_FILE_PREFIX: "/backups/kosha" },
      { run, stagingDir: dir, log: () => {} },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(502);
    // The failing segment and the error text are in the message.
    expect(err.message).toMatch(/000000010000000000000002/);
    expect(err.message).toMatch(/ECONNRESET/);
    // Fail closed: no marker, walg.env, backup-name — and no half-written .tmp.
    for (const f of ["restore-request.json", "walg.env", "backup-name"]) {
      await expect(readFile(join(dir, f), "utf8")).rejects.toThrow();
    }
    const { readdir } = await import("node:fs/promises");
    const wal = await readdir(join(dir, "wal"));
    expect(wal.filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("fetches missing segments from the start and skips ones already staged", async () => {
    const { createHash } = await import("node:crypto");
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(join(dir, "wal"), { recursive: true });
    await writeFile(join(dir, "wal", "000000010000000000000002"), "existing");
    // .dest must carry THIS pass's walgEnv fingerprint, or the strict wipe
    // (unknown provenance counts as changed) removes the pre-staged segment.
    await writeFile(join(dir, "wal", ".dest"), createHash("sha256").update(JSON.stringify({})).digest("hex"));
    const run = fakeRun();
    const result = await stageRestore(
      { backup: "base_000000010000000000000001", recoveryTargetTime: "2026-12-20T02:00:00Z" },
      {},
      { run, stagingDir: dir, log: () => {} },
    );
    // start segment ...0001: 1 fetched, 2 pre-exists, 3 fetched, 4 miss-probe -> stop.
    expect(result.staged).toBe(3);
    expect(fetchedNames(calls)).toEqual([
      "000000010000000000000001",
      "000000010000000000000003",
      "000000010000000000000004", // probe that missed; ends the shipped range
    ]);
    // Atomic fetch: every wal-fetch target is <name>.tmp ...
    expect(fetchTargets(calls).every((t) => t.endsWith(".tmp"))).toBe(true);
    // ... and no .tmp remains after staging.
    const { readdir } = await import("node:fs/promises");
    const wal = await readdir(join(dir, "wal"));
    expect(wal.filter((f) => f.endsWith(".tmp"))).toEqual([]);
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
    expect(fetchedNames(calls)).toEqual([
      "000000010000000000000001",
      "000000010000000000000002",
      "000000010000000000000003",
      "000000010000000000000004", // probe that missed; ends the shipped range
    ]);
  });

  it("wipes pre-staged WAL and refetches when the .dest fingerprint is absent", async () => {
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(join(dir, "wal"), { recursive: true });
    await writeFile(join(dir, "wal", "000000010000000000000001"), "existing");
    // No .dest = unknown provenance -> the strict wipe counts it as changed.
    const result = await stageRestore(
      { backup: "base_000000010000000000000001" },
      { WALG_FILE_PREFIX: "/backups/kosha" },
      { run: fakeRun(), stagingDir: dir, log: () => {} },
    );
    expect(result.staged).toBe(3);
    // ...0001 refetched despite pre-existing; probe ...0004 ends the range.
    expect(fetchedNames(calls)).toEqual([
      "000000010000000000000001",
      "000000010000000000000002",
      "000000010000000000000003",
      "000000010000000000000004",
    ]);
  });

  it("wipes staged WAL when the destination changes", async () => {
    const run = fakeRun();
    await stageRestore({ backup: "base_000000010000000000000001" }, { WALG_FILE_PREFIX: "/backups/a" }, { run, stagingDir: dir, log: () => {} });
    calls.length = 0;
    await stageRestore({ backup: "base_000000010000000000000001" }, { WALG_FILE_PREFIX: "/backups/b" }, { run, stagingDir: dir, log: () => {} });
    // Everything refetched: the previous destination's WAL was wiped, not reused.
    expect(fetchedNames(calls)).toEqual([
      "000000010000000000000001",
      "000000010000000000000002",
      "000000010000000000000003",
      "000000010000000000000004",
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
        if (args[1] !== "000000010000000000000001") throw walMiss(args[1]!);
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