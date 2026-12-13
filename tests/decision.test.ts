import { afterEach, describe, expect, it, vi } from "vitest";
import { abortableFetch, echoingFetch, fakeFetch } from "./fakes";
import type { DecisionQuestion } from "../src/decision";

const noul: DecisionQuestion = { id: "q1", type: "noul", instructions: "i" };

/** The circuit breaker is in-process module state — a fresh module per test. */
async function loadDecide() {
  vi.resetModules();
  return (await import("../src/decision")).decide;
}

afterEach(() => vi.useRealTimers());

describe("decide", () => {
  it("posts {state, questions} to <base>/systemone, normalizing trailing slashes", async () => {
    const decide = await loadDecide();
    const { impl, requests } = echoingFetch((question) => ({ type: question.type, noul: 0.7 }));
    const cases: [string, string][] = [
      ["http://d:5040/", "http://d:5040/systemone"],
      ["http://d:5040", "http://d:5040/systemone"],
      ["http://d:5040/v1/", "http://d:5040/v1/systemone"],
    ];
    for (const [endpoint] of cases) {
      await decide(endpoint, 1000, "state here", [noul], impl);
    }
    expect(requests.map((r) => r.url)).toEqual(cases.map(([, url]) => url));
    const body = requests[0].body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["questions", "state"]);
    expect(body.state).toBe("state here");
    // Wire format the live server accepts: id-keyed map, not an array.
    expect(Object.keys(body.questions as object)).toEqual(["q1"]);
  });

  it("returns answers keyed by question id, one per question type", async () => {
    const decide = await loadDecide();
    const { impl } = echoingFetch((question) => {
      if (question.type === "noul") return { type: "noul", noul: 0.8 };
      if (question.type === "choice") return { type: "choice", choice: "dup", probabilities: [1, 0, 0], confidence: 0.9 };
      return { type: "score", score: 1.5, probabilities: [], confidence: 0.8, legend: {} };
    });
    const answers = await decide(
      "http://d:5040",
      1000,
      "s",
      [
        { id: "n", type: "noul", instructions: "i" },
        { id: "c", type: "choice", instructions: "i", criteria: { none: null, dup: null, sup: null } },
        { id: "s", type: "score", instructions: "i", criteria: ["low", "mid", "high"] },
      ],
      impl,
    );
    expect(answers.n).toEqual({ type: "noul", noul: 0.8 });
    expect(answers.c).toEqual({ type: "choice", choice: "dup", probabilities: [1, 0, 0], confidence: 0.9 });
    expect(answers.s).toEqual({ type: "score", score: 1.5, probabilities: [], confidence: 0.8, legend: {} });
  });

  it("throws when an answer is missing for a question id", async () => {
    const decide = await loadDecide();
    const { impl } = fakeFetch({ answers: {} });
    await expect(decide("http://d:5040", 1000, "s", [noul], impl)).rejects.toThrow(/missing/i);
  });

  it("throws on a type mismatch", async () => {
    const decide = await loadDecide();
    const { impl } = fakeFetch({ answers: { q1: { type: "choice", choice: "a" } } });
    await expect(decide("http://d:5040", 1000, "s", [noul], impl)).rejects.toThrow(/type mismatch/i);
  });

  it("throws on noul outside [0,1] and accepts the boundaries", async () => {
    for (const noulValue of [1.2, -0.2]) {
      const decide = await loadDecide();
      const { impl } = fakeFetch({ answers: { q1: { type: "noul", noul: noulValue } } });
      await expect(decide("http://d:5040", 1000, "s", [noul], impl)).rejects.toThrow(/noul/i);
    }
    for (const noulValue of [0, 1]) {
      const decide = await loadDecide();
      const { impl } = fakeFetch({ answers: { q1: { type: "noul", noul: noulValue } } });
      await expect(decide("http://d:5040", 1000, "s", [noul], impl)).resolves.toEqual({
        q1: { type: "noul", noul: noulValue },
      });
    }
  });

  it("throws on a choice not among the criteria keys", async () => {
    const question: DecisionQuestion = { id: "q1", type: "choice", instructions: "i", criteria: { a: null, b: null } };
    // "toString" is on Object.prototype, not an own criteria key.
    for (const value of ["ghost", "toString"]) {
      const decide = await loadDecide();
      const { impl } = fakeFetch({ answers: { q1: { type: "choice", choice: value, confidence: 0.9 } } });
      await expect(decide("http://d:5040", 1000, "s", [question], impl)).rejects.toThrow(/choice/i);
    }
  });

  it("throws on a choice answer without a confidence", async () => {
    const decide = await loadDecide();
    const { impl } = fakeFetch({ answers: { q1: { type: "choice", choice: "a", probabilities: [1, 0] } } });
    const question: DecisionQuestion = { id: "q1", type: "choice", instructions: "i", criteria: { a: null, b: null } };
    await expect(decide("http://d:5040", 1000, "s", [question], impl)).rejects.toThrow(/confidence/i);
  });

  it("throws on score NaN or outside [0, n-1] and accepts fractional scores", async () => {
    const question: DecisionQuestion = { id: "q1", type: "score", instructions: "i", criteria: ["low", "mid", "high"] };
    for (const score of [2.5, -0.5, null]) {
      const decide = await loadDecide();
      const { impl } = fakeFetch({ answers: { q1: { type: "score", score, confidence: 0.9 } } });
      await expect(decide("http://d:5040", 1000, "s", [question], impl)).rejects.toThrow(/score/i);
    }
    const decide = await loadDecide();
    const { impl } = fakeFetch({ answers: { q1: { type: "score", score: 1.88, confidence: 0.9 } } });
    await expect(decide("http://d:5040", 1000, "s", [question], impl)).resolves.toEqual({
      q1: { type: "score", score: 1.88, confidence: 0.9 },
    });
  });

  it("passes an AbortSignal.timeout and rejects when the signal fires", async () => {
    const decide = await loadDecide();
    const { impl, requests } = abortableFetch(5000);
    const error = await decide("http://d:5040", 20, "s", [noul], impl).then(() => null, (e: unknown) => e);
    expect(error).toBeTruthy();
    expect(requests[0].signal).toBeInstanceOf(AbortSignal);
  });

  it("opens a 60s circuit breaker after a failure and skips calls while open", async () => {
    vi.useFakeTimers();
    const decide = await loadDecide();
    let calls = 0;
    const impl = (async () => {
      calls += 1;
      return new Response("{}", { status: 500 });
    }) as unknown as typeof fetch;
    await expect(decide("http://d:5040", 5000, "s", [noul], impl)).rejects.toThrow(/500/);
    vi.setSystemTime(Date.now() + 30_000);
    await expect(decide("http://d:5040", 5000, "s", [noul], impl)).rejects.toThrow(/breaker/i);
    expect(calls).toBe(1);
    vi.setSystemTime(Date.now() + 31_000);
    await expect(decide("http://d:5040", 5000, "s", [noul], impl)).rejects.toThrow(/500/);
    expect(calls).toBe(2);
  });
});
