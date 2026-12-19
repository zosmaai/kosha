import { describe, expect, it } from "vitest";
import type { KoshaConfig } from "../src/config";
import { DURABILITY_CRITERIA } from "../src/llm";
import { CATEGORY_DESCRIPTION, CATEGORIES } from "../src/types";
import { createFallbackValidator, createValidator } from "../src/validator";
import { echoingFetch, fakeFetch } from "./fakes";

const cfg: KoshaConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  agentNames: [],
  allowedDomains: [],
  decisionEndpoint: "http://d:5040/v1",
  recallMinScore: 2,
  recallFusionWeights: [1, 1],
};

const durable = (noul: number) => (q: { id: string; type: string }) =>
  q.type === "noul"
    ? { type: "noul", noul }
    : { type: "choice", choice: "fact", confidence: 0.4 };

describe("createValidator", () => {
  it("asks two questions per item in one decide call and returns per-item results", async () => {
    const { impl, requests } = echoingFetch(durable(0.9));
    const results = await createValidator(cfg, impl)([
      { category: "fact", content: "a" },
      { category: "howto", content: "b" },
    ]);
    expect(requests).toHaveLength(1);
    const body = requests[0].body as { questions: Record<string, { type: string }>; state: string };
    expect(Object.keys(body.questions)).toEqual(["durable_0", "category_0", "durable_1", "category_1"]);
    expect(Object.values(body.questions).map((q) => q.type)).toEqual(["noul", "choice", "noul", "choice"]);
    expect(body.state).toContain("item_0 [fact]: a");
    expect(results).toEqual([
      { keep: true, category: "fact", probability: 0.9 },
      { keep: true, category: "howto", probability: 0.9 },
    ]);
  });

  it("gates durability at noul 0.5 and reports the probability", async () => {
    const below = await createValidator(cfg, echoingFetch(durable(0.49)).impl)([{ category: "fact", content: "x" }]);
    expect(below).toEqual([{ keep: false, category: "fact", probability: 0.49 }]);
    const at = await createValidator(cfg, echoingFetch(durable(0.5)).impl)([{ category: "fact", content: "x" }]);
    expect(at[0].keep).toBe(true);
  });

  it("overrides the category only at confidence >= 0.5", async () => {
    const pick = (confidence: number) => (q: { id: string; type: string }) =>
      q.type === "noul" ? { type: "noul", noul: 0.9 } : { type: "choice", choice: "lesson", confidence };
    const low = await createValidator(cfg, echoingFetch(pick(0.4)).impl)([{ category: "fact", content: "x" }]);
    expect(low[0].category).toBe("fact");
    const high = await createValidator(cfg, echoingFetch(pick(0.5)).impl)([{ category: "fact", content: "x" }]);
    expect(high[0].category).toBe("lesson");
  });

  it("reuses the distill criteria wording and the category description", async () => {
    const { impl, requests } = echoingFetch(durable(0.9));
    await createValidator(cfg, impl)([{ category: "fact", content: "x" }]);
    const body = requests[0].body as { questions: Record<string, { instructions: string; criteria?: Record<string, null> }> };
    const qs = Object.values(body.questions);
    expect(qs[0].instructions).toContain(DURABILITY_CRITERIA);
    expect(qs[1].instructions).toContain(CATEGORY_DESCRIPTION);
    expect(Object.keys(qs[1].criteria ?? {})).toEqual([...CATEGORIES]);
  });

  it("returns no results without a call for an empty batch", async () => {
    const { impl, requests } = echoingFetch(durable(0.9));
    expect(await createValidator(cfg, impl)([])).toEqual([]);
    expect(requests).toHaveLength(0);
  });
});

describe("createFallbackValidator", () => {
  const chat = (content: string) => fakeFetch({ choices: [{ message: { content } }] });

  it("asks one chat call per batch and gates durability at 0.5", async () => {
    const { impl, requests } = chat(
      '{"items":[{"durability":0.9,"category":"howto"},{"durability":0.2,"category":"fact"}]}',
    );
    const results = await createFallbackValidator(cfg, impl)([
      { category: "fact", content: "a" },
      { category: "fact", content: "b" },
    ]);
    expect(requests).toHaveLength(1);
    expect(results).toEqual([
      { keep: true, category: "howto", probability: 0.9 },
      { keep: false, category: "fact", probability: 0.2 },
    ]);
  });

  it("keeps the caller category when the model invents one", async () => {
    const { impl } = chat('{"items":[{"durability":0.9,"category":"vibe"}]}');
    const results = await createFallbackValidator(cfg, impl)([{ category: "lesson", content: "x" }]);
    expect(results[0].category).toBe("lesson");
  });

  it("throws on durability outside [0,1] (fail-closed)", async () => {
    const { impl } = chat('{"items":[{"durability":1.5,"category":"fact"}]}');
    await expect(createFallbackValidator(cfg, impl)([{ category: "fact", content: "x" }])).rejects.toThrow(/durability/);
  });

  it("throws when the reply has fewer items than sent (fail-closed)", async () => {
    const { impl } = chat('{"items":[{"durability":0.9,"category":"fact"}]}');
    await expect(
      createFallbackValidator(cfg, impl)([
        { category: "fact", content: "a" },
        { category: "fact", content: "b" },
      ]),
    ).rejects.toThrow(/count mismatch/);
  });
});
