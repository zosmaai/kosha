import { describe, expect, it, vi } from "vitest";
import { captureTurns } from "../src/capture";

const turns = [
  { role: "user" as const, text: "books close on the 5th" },
  { role: "assistant" as const, text: "noted" },
];
const rememberOk = async () => ({ action: "inserted" as const, id: "m1" });
const keep = { keep: true, category: "fact" as const, probability: 0.9 };
const reject = { keep: false, category: "fact" as const, probability: 0.1 };

describe("captureTurns", () => {
  it("distills, validates, remembers survivors", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "books close on the 5th" }], validate: async () => [keep], remember },
      turns,
    );
    expect(outcome.stored).toHaveLength(1);
    expect(outcome.rejected).toBe(0);
    expect(remember).toHaveBeenCalledWith("fact", "books close on the 5th");
  });

  it("drops candidates the validator rejects", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }, { category: "fact", content: "b" }], validate: async () => [reject, keep], remember },
      turns,
    );
    expect(outcome.rejected).toBe(1);
    expect(remember).toHaveBeenCalledTimes(1);
  });

  it("stores nothing when the validator throws (outage)", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }], validate: async () => { throw new Error("outage"); }, remember },
      turns,
    );
    expect(outcome.stored).toHaveLength(0);
    expect(outcome.rejected).toBe(1);
    expect(remember).not.toHaveBeenCalled();
  });

  it("stores nothing when no validator is configured (never store unchecked)", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns({ distill: async () => [{ category: "fact", content: "x" }], remember }, turns);
    expect(outcome).toEqual({ stored: [], rejected: 0 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("drops candidates when the validator returns fewer results than sent", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }, { category: "fact", content: "b" }], validate: async () => [keep], remember },
      turns,
    );
    expect(outcome).toEqual({ stored: [], rejected: 2 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("empty turns are a no-op", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns({ distill: async () => [{ category: "fact", content: "x" }], validate: async () => [keep], remember }, []);
    expect(outcome).toEqual({ stored: [], rejected: 0 });
    expect(remember).not.toHaveBeenCalled();
  });
});