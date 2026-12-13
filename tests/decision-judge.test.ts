import { afterEach, describe, expect, it, vi } from "vitest";
import type { KoshaConfig } from "../src/config";
import type { JudgeInput } from "../src/llm";
import { DURABILITY_CRITERIA } from "../src/llm";
import { createDecisionJudge } from "../src/decision-judge";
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

const input: JudgeInput = {
  content: "new memory",
  category: "howto",
  candidates: [{ id: "m1", content: "old memory", category: "fact" }],
};

/** Fresh module per test: decide()'s circuit breaker is in-process state. */
async function loadJudge(fetchImpl: typeof fetch) {
  vi.resetModules();
  const { createDecisionJudge: create } = await import("../src/decision-judge");
  return create(cfg, fetchImpl);
}

afterEach(() => vi.useRealTimers());

/** Handler factory: decision choice + per-candidate obsolete/durability answers. */
function answers(opts: {
  decision: "none" | "dup" | "sup";
  confidence?: number;
  obsolete?: number;
  durability?: number;
}) {
  return (q: { id: string; type: string }) => {
    if (q.id === "decision") {
      return { type: "choice", choice: opts.decision, probabilities: [0.1, 0.8, 0.1], confidence: opts.confidence ?? 0.8 };
    }
    if (q.type === "score") return { type: "score", score: opts.obsolete ?? 2, probabilities: [], confidence: 0.9 };
    return { type: "noul", noul: opts.durability ?? 0.9 };
  };
}

describe("createDecisionJudge", () => {
  it("asks one decision question plus obsolete and durability per candidate", async () => {
    const { impl, requests } = echoingFetch(answers({ decision: "none" }));
    const judge = await loadJudge(impl);
    expect(await judge(input)).toEqual({ action: "insert" });
    const body = requests[0].body as {
      questions: { id: string; type: string; instructions: string; criteria?: string[] | Record<string, null> }[];
      state: string;
    };
    expect(body.questions.map((q) => q.id)).toEqual(["decision", "s_0", "durable_0"]);
    expect(body.questions.map((q) => q.type)).toEqual(["choice", "score", "noul"]);
    expect(body.questions[0].criteria).toEqual({ none: null, dup: null, sup: null });
    expect(body.questions[1].criteria).toEqual(["still fresh", "partially outdated", "fully outdated"]);
    expect(body.questions[2].instructions).toContain(DURABILITY_CRITERIA);
    expect(body.state).toBe("new: new memory\ncandidates:\n- [fact] old memory (m1)");
  });

  it("returns duplicate when the action, obsolete, durability and confidence all allow it", async () => {
    const judge = await loadJudge(echoingFetch(answers({ decision: "sup" })).impl);
    expect(await judge(input)).toEqual({ action: "duplicate", id: "m1" });
  });

  it("treats dup as none when the obsolete score is empty", async () => {
    const judge = await loadJudge(echoingFetch(answers({ decision: "dup", obsolete: 0 })).impl);
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("gates supersede on a non-empty obsolete score", async () => {
    const judge = await loadJudge(echoingFetch(answers({ decision: "sup", obsolete: 0 })).impl);
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("lets insert ignore obsolete and durability", async () => {
    const judge = await loadJudge(echoingFetch(answers({ decision: "none", obsolete: 0, durability: 0 })).impl);
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("blocks duplicate below confidence 0.5", async () => {
    const judge = await loadJudge(echoingFetch(answers({ decision: "dup", confidence: 0.4 })).impl);
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("blocks supersede-duplicate below durability 0.5", async () => {
    const judge = await loadJudge(echoingFetch(answers({ decision: "sup", durability: 0.4 })).impl);
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("inserts blindly when the decision call fails", async () => {
    const judge = await loadJudge(fakeFetch({ error: "boom" }, 500).impl);
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("inserts without a call when there are no candidates", async () => {
    const { impl, requests } = echoingFetch(answers({ decision: "none" }));
    const judge = await loadJudge(impl);
    expect(await judge({ ...input, candidates: [] })).toEqual({ action: "insert" });
    expect(requests).toHaveLength(0);
  });
});
