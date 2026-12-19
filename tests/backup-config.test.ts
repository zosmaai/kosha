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