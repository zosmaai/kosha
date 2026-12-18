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
      { turns },
    );
    expect(outcome).toEqual({ stored: [{ action: "inserted", id: "m1" }], rejected: 0, unvalidated: 0 });
    expect(remember).toHaveBeenCalledWith("fact", "books close on the 5th");
  });

  it("drops candidates the validator rejects", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }, { category: "fact", content: "b" }], validate: async () => [reject, keep], remember },
      { turns },
    );
    expect(outcome).toEqual({ stored: [{ action: "inserted", id: "m1" }], rejected: 1, unvalidated: 0 });
    expect(remember).toHaveBeenCalledTimes(1);
  });

  it("reports everything unvalidated when the validator throws (outage)", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      {
        distill: async () => [{ category: "fact", content: "a" }],
        validate: async () => {
          throw new Error("outage");
        },
        remember,
      },
      { turns },
    );
    expect(outcome).toEqual({ stored: [], rejected: 0, unvalidated: 1 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("reports candidates unvalidated when no validator is configured (never store unchecked)", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns({ distill: async () => [{ category: "fact", content: "x" }], remember }, { turns });
    expect(outcome).toEqual({ stored: [], rejected: 0, unvalidated: 1 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("reports everything unvalidated when the validator returns fewer results than sent", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }, { category: "fact", content: "b" }], validate: async () => [keep], remember },
      { turns },
    );
    expect(outcome).toEqual({ stored: [], rejected: 0, unvalidated: 2 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("empty turns are a no-op", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "x" }], validate: async () => [keep], remember },
      { turns: [] },
    );
    expect(outcome).toEqual({ stored: [], rejected: 0, unvalidated: 0 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("distills plain text in chunks — callers never chunk", async () => {
    const sizes: number[] = [];
    const para = "x".repeat(40_000);
    const outcome = await captureTurns(
      {
        distill: async (text) => {
          sizes.push(text.length);
          return [];
        },
        remember: rememberOk,
      },
      { text: `${para}\n\n${para}` },
    );
    expect(sizes).toEqual([40_000, 40_000]);
    expect(outcome).toEqual({ stored: [], rejected: 0, unvalidated: 0 });
  });

  it("distills and stores plain text input", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "howto", content: "Mail items are chunked before distilling" }], validate: async () => [{ ...keep, category: "howto" as const }], remember },
      { text: "A Gmail item body." },
    );
    expect(outcome.stored).toHaveLength(1);
    expect(remember).toHaveBeenCalledWith("howto", "Mail items are chunked before distilling");
  });

  it("turns take precedence over text when both are present", async () => {
    let distilled = "";
    await captureTurns(
      {
        distill: async (text) => {
          distilled = text;
          return [];
        },
        remember: rememberOk,
      },
      { turns, text: "ignored" },
    );
    expect(distilled).toBe("user: books close on the 5th\n\nassistant: noted");
  });

  it("logs rejects to the provided sink", async () => {
    const lines: string[] = [];
    await captureTurns(
      {
        distill: async () => [{ category: "fact", content: "transient" }],
        validate: async () => [reject],
        remember: rememberOk,
        log: (line) => lines.push(line),
      },
      { turns },
    );
    expect(lines).toEqual(["[validate] rejected (0.10): transient"]);
  });
});
