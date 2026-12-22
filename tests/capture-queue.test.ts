import { describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fakes";
import { drainOnce, enqueueCapture, startCaptureDrain, MAX_ATTEMPTS } from "../src/capture-queue";

const row = { id: "q1", entity: "arjun", provenance: { machine: "capture", session_id: null }, turns: [{ role: "user" as const, text: "x" }], attempts: 0 };
const ok = { stored: [], rejected: 0, unvalidated: 0 };

/** FakeDb answering SELECT-from-queue with `rows`; everything else returns []. */
function queueDb(rows: Record<string, unknown>[]) {
  return new FakeDb((sql) => {
    if (sql.includes("FROM capture_queue") && sql.trimStart().startsWith("SELECT")) {
      expect(sql).toContain("FOR UPDATE SKIP LOCKED");
      return rows;
    }
    return [];
  });
}

describe("enqueueCapture", () => {
  it("inserts one row and returns its id", async () => {
    const db = new FakeDb(() => [{ id: "q1" }]);
    expect(await enqueueCapture(db, "arjun", { session_id: null, machine: "capture" }, row.turns)).toBe("q1");
    const ins = db.calls.find((c) => c.sql.includes("INSERT INTO capture_queue"))!;
    expect(ins.params).toEqual(["arjun", JSON.stringify({ session_id: null, machine: "capture" }), JSON.stringify(row.turns)]);
  });
});

describe("drainOnce", () => {
  it("does nothing on an empty queue", async () => {
    const capture = vi.fn();
    const db = queueDb([]);
    expect(await drainOnce({ db, capture })).toBe(false);
    expect(capture).not.toHaveBeenCalled();
  });

  it("claims, runs capture, deletes on success", async () => {
    const capture = vi.fn(async () => ok);
    const db = queueDb([row]);
    expect(await drainOnce({ db, capture })).toBe(true);
    expect(capture).toHaveBeenCalledWith(row);
    const claimed = db.calls.find((c) => c.sql.includes("SET status = 'processing'"))!;
    expect(claimed.params).toEqual(["q1"]);
    expect(db.calls.some((c) => c.sql.includes("DELETE FROM capture_queue"))).toBe(true);
  });

  it("requeues when the outcome is unvalidated (outage never drops)", async () => {
    const db = queueDb([row]);
    await drainOnce({ db, capture: async () => ({ stored: [], rejected: 0, unvalidated: 2 }) });
    const re = db.calls.find((c) => c.sql.includes("SET status = 'queued'"))!;
    expect(re.params).toEqual(["q1"]);
    expect(db.calls.some((c) => c.sql.includes("DELETE"))).toBe(false);
  });

  it("leaves the row processing on throw (stale window retries)", async () => {
    const db = queueDb([row]);
    await drainOnce({ db, capture: async () => { throw new Error("llm down"); }, log: () => {} });
    expect(db.calls.some((c) => c.sql.includes("DELETE"))).toBe(false);
    expect(db.calls.some((c) => c.sql.includes("SET status = 'queued'"))).toBe(false);
  });

  it("marks failed and skips capture at MAX_ATTEMPTS", async () => {
    const capture = vi.fn();
    const db = queueDb([{ ...row, attempts: MAX_ATTEMPTS }]);
    expect(await drainOnce({ db, capture, log: () => {} })).toBe(true);
    expect(capture).not.toHaveBeenCalled();
    expect(db.calls.some((c) => c.sql.includes("status = 'failed'"))).toBe(true);
  });
});

describe("startCaptureDrain", () => {
  it("never overlaps drains and stops cleanly", async () => {
    vi.useFakeTimers();
    let started!: () => void;
    let proceed!: () => void;
    const gateOpen = new Promise<void>((r) => { proceed = r; });
    const startedP = new Promise<void>((r) => { started = r; });
    const slow = vi.fn(async () => { started(); await gateOpen; return ok; });
    const db = queueDb([row]);
    const stop = startCaptureDrain({ db, capture: slow }, 1000);
    await vi.advanceTimersByTimeAsync(1000); // arm the first tick
    await startedP; // first drain is mid-flight
    await vi.advanceTimersByTimeAsync(10_000); // unguarded ticks would pile up here
    expect(slow).toHaveBeenCalledTimes(1);
    proceed();
    await vi.advanceTimersByTimeAsync(1000);
    expect(slow).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(slow).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});