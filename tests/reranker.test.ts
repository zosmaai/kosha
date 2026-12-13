import { describe, expect, it } from "vitest";
import type { KoshaConfig } from "../src/config";
import { createReranker } from "../src/reranker";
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
};

const score = (value: number) => () => ({ type: "score", score: value, probabilities: [], confidence: 0.9 });

describe("createReranker", () => {
  it("asks one score question per hit with the rubric and returns scores by id", async () => {
    const { impl, requests } = echoingFetch(score(2));
    const out = await createReranker(cfg, impl)({
      query: "deploy steps",
      hits: [
        { id: "a", text: "use niri" },
        { id: "b", text: "use ghostty" },
      ],
    });
    expect(out).toEqual([
      { id: "a", score: 2 },
      { id: "b", score: 2 },
    ]);
    const body = requests[0].body as {
      questions: { id: string; type: string; instructions: string; criteria: string[] }[];
      state: string;
    };
    expect(body.questions.map((q) => q.id)).toEqual(["r_0", "r_1"]);
    expect(body.questions.every((q) => q.type === "score")).toBe(true);
    expect(body.questions[0].criteria).toEqual([
      "no lexical overlap",
      "topic overlap but different knowledge",
      "same topic, useful context",
      "directly answers the query",
      "this is the thing being asked for",
    ]);
    expect(body.questions[0].instructions).toContain("deploy steps");
    expect(body.questions[0].instructions).toContain("use niri");
    expect(body.state).toBe("r_0: use niri\nr_1: use ghostty");
  });

  it("caps per-hit text at 500 chars in instructions and state", async () => {
    const long = `${"x".repeat(500)}TAIL`;
    const { impl, requests } = echoingFetch(score(0));
    await createReranker(cfg, impl)({ query: "q", hits: [{ id: "a", text: long }] });
    const body = requests[0].body as { questions: { instructions: string }[]; state: string };
    expect(body.questions[0].instructions).toContain("x".repeat(490));
    expect(body.questions[0].instructions).not.toContain("TAIL");
    expect(body.state).toBe(`r_0: ${"x".repeat(500)}`);
  });

  it("propagates decision failures so recall can keep RRF order", async () => {
    const rerank = createReranker(cfg, fakeFetch({ error: "boom" }, 500).impl);
    await expect(rerank({ query: "q", hits: [{ id: "a", text: "x" }] })).rejects.toThrow(/500/);
  });
});
