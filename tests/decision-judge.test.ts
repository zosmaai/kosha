import { afterEach, describe, expect, it, vi } from "vitest";
import type { KoshaConfig } from "../src/config";
import { DURABILITY_CRITERIA } from "../src/llm";
import type { JudgeInput } from "../src/llm";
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
  recallMinScore: 2,
  recallFusionWeights: [1, 1],
};

const input: JudgeInput = {
  content: "new memory",
  category: "howto",
  candidates: [
    { id: "m1", content: "old one", category: "fact" },
    { id: "m2", content: "old two", category: "lesson" },
  ],
};
const ids = input.candidates.map((c) => c.id);

/** The circuit breaker is in-process module state — a fresh module per test. */
async function loadJudge(fetchImpl: typeof fetch) {
  vi.resetModules();
  return (await import("../src/decision-judge")).createDecisionJudge(cfg, fetchImpl);
}

afterEach(() => vi.useRealTimers());

const choice = (c: string, confidence = 0.9) => ({ type: "choice", choice: c, probabilities: [], confidence });

/** One fake answer set for the whole question batch. */
function answers(opts: {
  rel?: "none" | "dup" | "sup";
  action?: "insert" | "duplicate" | "supersede";
  actionConfidence?: number;
  obsolete?: number[];
  durable?: number;
} = {}) {
  return (q: { id: string }) => {
    if (q.id === "rel") return choice(opts.rel ?? "none");
    if (q.id === "action") return choice(opts.action ?? "insert", opts.actionConfidence ?? 0.9);
    if (q.id === "durable") return { type: "noul", noul: opts.durable ?? 0.9 };
    return { type: "noul", noul: opts.obsolete?.[ids.indexOf(q.id.slice("obsolete_".length))] ?? 0 };
  };
}

describe("createDecisionJudge", () => {
  it("asks rel, one obsolete noul per candidate, durable, and the authoritative action", async () => {
    const { impl, requests } = echoingFetch(answers());
    const judge = await loadJudge(impl);
    expect(await judge(input)).toEqual({ action: "insert" });
    const body = requests[0].body as {
      questions: Record<string, { type: string; instructions: string; criteria?: string[] | Record<string, null> }>;
      state: string;
    };
    expect(Object.keys(body.questions)).toEqual(["rel", "obsolete_m1", "obsolete_m2", "durable", "action"]);
    const qs = Object.values(body.questions);
    expect(qs.map((q) => q.type)).toEqual(["choice", "noul", "noul", "noul", "choice"]);
    expect(qs[0].criteria).toEqual({ none: null, dup: null, sup: null });
    expect(qs[4].criteria).toEqual({ insert: null, duplicate: null, supersede: null });
    // The obsolete questions name their candidate explicitly.
    expect(qs[1].instructions).toContain("m1");
    expect(qs[1].instructions).toContain("old one");
    expect(qs[3].instructions).toContain(DURABILITY_CRITERIA);
    expect(body.state).toBe("new: new memory\nexisting:\nm1 [fact]: old one\nm2 [lesson]: old two");
  });

  it("supersedes with exactly the candidates whose obsolete noul is >= 0.5", async () => {
    const judge = await loadJudge(
      echoingFetch(answers({ rel: "sup", action: "supersede", obsolete: [0.9, 0.1] })).impl,
    );
    expect(await judge(input)).toEqual({ action: "supersede", ids: ["m1"] });
  });

  it("inserts when the supersede obsolete set is empty", async () => {
    const judge = await loadJudge(
      echoingFetch(answers({ rel: "sup", action: "supersede", obsolete: [0.4, 0.2] })).impl,
    );
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("duplicates the candidate the obsolete noul points at, with no obsolete gate", async () => {
    const judge = await loadJudge(
      echoingFetch(answers({ rel: "dup", action: "duplicate", obsolete: [0.1, 0.8] })).impl,
    );
    expect(await judge(input)).toEqual({ action: "duplicate", id: "m2" });
    // obsolete stays out of the dup gate: an all-zero set still duplicates (first candidate).
    const blind = await loadJudge(echoingFetch(answers({ rel: "dup", action: "duplicate" })).impl);
    expect(await blind(input)).toEqual({ action: "duplicate", id: "m1" });
  });

  it("turns a duplicate verdict into insert when rel is none", async () => {
    const judge = await loadJudge(echoingFetch(answers({ rel: "none", action: "duplicate" })).impl);
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("requires rel=dup exactly for a duplicate verdict", async () => {
    const judge = await loadJudge(echoingFetch(answers({ rel: "sup", action: "duplicate" })).impl);
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("ignores a duplicate below 0.5 confidence or durability", async () => {
    const lowConf = await loadJudge(
      echoingFetch(answers({ rel: "dup", action: "duplicate", actionConfidence: 0.4 })).impl,
    );
    expect(await lowConf(input)).toEqual({ action: "insert" });
    const lowDurable = await loadJudge(
      echoingFetch(answers({ rel: "dup", action: "duplicate", durable: 0.4 })).impl,
    );
    expect(await lowDurable(input)).toEqual({ action: "insert" });
  });

  it("lets action=insert ignore rel, obsolete and durability", async () => {
    const judge = await loadJudge(echoingFetch(answers({ rel: "sup", obsolete: [0.9, 0.9], durable: 0 })).impl);
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("forces insert when rel is none, whatever the action says", async () => {
    const judge = await loadJudge(
      echoingFetch(answers({ rel: "none", action: "supersede", obsolete: [0.9, 0.9] })).impl,
    );
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("requires rel=sup exactly for a supersede verdict", async () => {
    const judge = await loadJudge(
      echoingFetch(answers({ rel: "dup", action: "supersede", obsolete: [0.9, 0.1] })).impl,
    );
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("never maps supersede to duplicate", async () => {
    const judge = await loadJudge(
      echoingFetch(answers({ rel: "sup", action: "supersede", obsolete: [0.9, 0.9] })).impl,
    );
    const verdict = await judge(input);
    expect(verdict.action).toBe("supersede");
    expect(verdict).toEqual({ action: "supersede", ids: ["m1", "m2"] });
  });

  it("inserts blindly when the decision call fails", async () => {
    const judge = await loadJudge(fakeFetch({ error: "boom" }, 500).impl);
    expect(await judge(input)).toEqual({ action: "insert" });
  });

  it("inserts without a call when there are no candidates", async () => {
    const { impl, requests } = echoingFetch(answers());
    const judge = await loadJudge(impl);
    expect(await judge({ ...input, candidates: [] })).toEqual({ action: "insert" });
    expect(requests).toHaveLength(0);
  });
});
