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
