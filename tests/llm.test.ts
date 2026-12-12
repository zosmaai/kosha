import { describe, expect, it } from "vitest";
import { createDistiller, createJudge, parseCandidates, parseVerdict } from "../src/llm.js";
import { fakeFetch } from "./fakes.js";

const ids = ["m1", "m2"];

describe("parseVerdict", () => {
  it("returns insert when there is nothing to compare against", () => {
    expect(parseVerdict({ action: "duplicate", id: "m1" }, [])).toEqual({ action: "insert" });
  });

  it("accepts a duplicate verdict naming a candidate", () => {
    expect(parseVerdict({ action: "duplicate", id: "m2" }, ids)).toEqual({
      action: "duplicate",
      id: "m2",
    });
  });

  it("drops a duplicate id that is not a candidate", () => {
    expect(parseVerdict({ action: "duplicate", id: "ghost" }, ids)).toEqual({ action: "insert" });
  });

  it("defaults a duplicate verdict without an id to the most similar candidate", () => {
    expect(parseVerdict({ action: "duplicate" }, ids)).toEqual({ action: "duplicate", id: "m1" });
  });

  it("keeps only candidate ids in a supersede verdict", () => {
    expect(parseVerdict({ action: "supersede", ids: ["m1", "ghost"] }, ids)).toEqual({
      action: "supersede",
      ids: ["m1"],
    });
  });

  it("falls back to insert when every supersede id is invented", () => {
    expect(parseVerdict({ action: "supersede", ids: ["ghost"] }, ids)).toEqual({ action: "insert" });
  });

  it("falls back to insert for garbage", () => {
    expect(parseVerdict(null, ids)).toEqual({ action: "insert" });
    expect(parseVerdict({ action: "nonsense" }, ids)).toEqual({ action: "insert" });
  });
});

describe("createJudge", () => {
  const cfg = { endpoint: "http://llm:8001/v1", llmModel: "judge" };

  it("sends the candidates and parses the reply", async () => {
    const { impl, requests } = fakeFetch({
      choices: [{ message: { content: '{"action":"supersede","ids":["m1"]}' } }],
    });
    const judge = createJudge(cfg, impl);
    const verdict = await judge({
      content: "Correction",
      category: "howto",
      candidates: [{ id: "m1", content: "Old way", category: "howto" }],
    });
    expect(verdict).toEqual({ action: "supersede", ids: ["m1"] });
    const body = requests[0].body as { messages: { content: string }[] };
    expect(body.messages[1].content).toContain("Old way");
    expect(body.messages[1].content).toContain("Correction");
  });

  it("tolerates a fenced json reply", async () => {
    const { impl } = fakeFetch({
      choices: [{ message: { content: '```json\n{"action":"duplicate","id":"m1"}\n```' } }],
    });
    const judge = createJudge(cfg, impl);
    expect(
      await judge({
        content: "x",
        category: "fact",
        candidates: [{ id: "m1", content: "y", category: "fact" }],
      }),
    ).toEqual({ action: "duplicate", id: "m1" });
  });

  it("throws so the caller can fail open", async () => {
    const { impl } = fakeFetch({ error: "boom" }, 500);
    const judge = createJudge(cfg, impl);
    await expect(
      judge({ content: "x", category: "fact", candidates: [{ id: "m1", content: "y", category: "fact" }] }),
    ).rejects.toThrow(/500/);
  });
});

describe("parseCandidates", () => {
  it("keeps valid categories and drops the rest", () => {
    expect(
      parseCandidates({
        memories: [
          { category: "fact", content: " Accounting closes books on the 5th. " },
          { category: "history", content: "nope" },
          { category: "lesson", content: "" },
        ],
      }),
    ).toEqual([{ category: "fact", content: "Accounting closes books on the 5th." }]);
  });

  it("returns an empty list for garbage", () => {
    expect(parseCandidates(null)).toEqual([]);
    expect(parseCandidates({ memories: "no" })).toEqual([]);
  });
});

describe("createDistiller", () => {
  it("returns parsed candidates from a session chunk", async () => {
    const { impl } = fakeFetch({
      choices: [{ message: { content: '{"memories":[{"category":"howto","content":"Run hk.pkl check before pushing."}]}' } }],
    });
    const distill = createDistiller({ endpoint: "http://llm:8001/v1", llmModel: "distill" }, impl);
    expect(await distill("user: how do we push?")).toEqual([
      { category: "howto", content: "Run hk.pkl check before pushing." },
    ]);
  });
});
