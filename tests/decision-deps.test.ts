import { describe, expect, it } from "vitest";
import type { KoshaConfig } from "../src/config";
import { createDecisionDeps } from "../src/decision-deps";
import { echoingFetch } from "./fakes";

const cfg: KoshaConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  agentNames: [],
  allowedDomains: [],
  decisionEndpoint: "http://d:5040/v1",
};

describe("createDecisionDeps", () => {
  it("disables the whole layer when the endpoint is unset", () => {
    expect(createDecisionDeps({ ...cfg, decisionEndpoint: undefined })).toEqual({});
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
