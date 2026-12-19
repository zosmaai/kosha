import { describe, expect, it } from "vitest";
import type { KoshaConfig } from "../src/config";
import { createDecisionDeps } from "../src/decision-deps";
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

describe("createDecisionDeps", () => {
  it("falls back to the chat-LLM validator when the endpoint is unset", async () => {
    const { impl, requests } = fakeFetch({
      choices: [{ message: { content: '{"items":[{"durability":0.9,"category":"fact"}]}' } }],
    });
    const deps = createDecisionDeps({ ...cfg, decisionEndpoint: undefined }, impl);
    expect(typeof deps.validate).toBe("function");
    expect(deps.judge).toBeUndefined();
    expect(deps.rerank).toBeUndefined();
    const out = await deps.validate!([{ category: "fact", content: "x" }]);
    expect(out[0]).toEqual({ keep: true, category: "fact", probability: 0.9 });
    expect(requests[0].url).toBe("http://llm/v1/chat/completions");
  });

  it("builds all three touchpoints and forwards the fetch impl", async () => {
    const { impl, requests } = echoingFetch((q) =>
      q.type === "noul"
        ? { type: "noul", noul: 0.9, confidence: 0.9 }
        : { type: "choice", choice: "fact", probabilities: [], confidence: 0.9 },
    );
    const deps = createDecisionDeps(cfg, impl);
    expect(typeof deps.validate).toBe("function");
    expect(typeof deps.judge).toBe("function");
    expect(typeof deps.rerank).toBe("function");
    const out = await deps.validate!([{ category: "fact", content: "x" }]);
    expect(out[0].keep).toBe(true);
    expect(requests[0].url).toBe("http://d:5040/v1/systemone");
  });
});
