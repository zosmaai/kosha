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