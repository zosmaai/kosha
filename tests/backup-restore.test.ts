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

// wal-fetch targets are <walDir>/<name>.tmp (atomic fetch); report the name.
const fetchedNames = (cs: string[][]) =>
  cs.filter((c) => c[0] === "wal-fetch").map((c) => c[1]!.split("/").pop()!.replace(/\.tmp$/, ""));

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
  it("throws 502 when the latest backup's start segment is past the shipped range", async () => {
    const run = fakeRun();
    // latest by time = base_...0005; its start segment ...0005 is not shipped.
    await expect(
      stageRestore({}, { WALG_FILE_PREFIX: "/backups/kosha" }, { run, stagingDir: dir, log: () => {} }),
    ).rejects.toThrow(
      /no WAL available for backup base_000000010000000000000005 from segment 000000010000000000000005 — WAL gap/,
    );
    expect(calls.map((c) => c[0])).toEqual(["backup-list", "wal-fetch"]);
    // Nothing is written: no marker, no walg.env, no backup-name.
    await expect(readFile(join(dir, "restore-request.json"), "utf8")).rejects.toThrow();
    await expect(readFile(join(dir, "walg.env"), "utf8")).rejects.toThrow();
    await expect(readFile(join(dir, "backup-name"), "utf8")).rejects.toThrow();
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
    // start segment ...0001: 1 fetched, 2 pre-exists, 3 fetched, 4 miss-probe -> stop.
    expect(result.staged).toBe(3);
    expect(fetchedNames(calls)).toEqual([
      "000000010000000000000001",
      "000000010000000000000003",
      "000000010000000000000004", // probe that missed; ends the shipped range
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
    expect(fetchedNames(calls)).toEqual([
      "000000010000000000000001",
      "000000010000000000000002",
      "000000010000000000000003",
      "000000010000000000000004", // probe that missed; ends the shipped range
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