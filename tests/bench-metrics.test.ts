import { describe, expect, it } from "vitest";
import {
  gateMisses,
  HELD_OUT_FROM,
  heldOutScores,
  mean,
  noiseRate,
  percentile,
  precisionInTopK,
  recallAtK,
  scorePoolByLabel,
  separationPasses,
} from "../scripts/bench-metrics";

describe("recallAtK", () => {
  it("counts relevant hits in top-k", () => {
    expect(recallAtK(["a", "b", "c"], ["a", "x", "b", "y"], 5)).toBeCloseTo(2 / 3);
  });
  it("limits the window to k", () => {
    expect(recallAtK(["a", "b", "c"], ["a", "x"], 2)).toBeCloseTo(1 / 3);
  });
  it("returns 0 when nothing is returned", () => {
    expect(recallAtK(["a"], [], 5)).toBe(0);
  });
  it("returns 1 when there is nothing relevant to find", () => {
    expect(recallAtK([], ["x"], 5)).toBe(1);
  });
});

describe("precisionInTopK", () => {
  it("divides hits by min(k, returned)", () => {
    expect(precisionInTopK(["a", "b"], ["a", "b", "x", "y"], 5)).toBeCloseTo(2 / 4);
    expect(precisionInTopK(["a"], ["a", "x"], 5)).toBeCloseTo(1 / 2);
  });
  it("returns 0 when nothing is returned", () => {
    expect(precisionInTopK(["a"], [], 5)).toBe(0);
  });
});

describe("noiseRate", () => {
  it("counts noise-labeled hits over the same denominator as precision", () => {
    expect(noiseRate(["x", "y"], ["x", "z", "w"], 5)).toBeCloseTo(1 / 3);
  });
  it("returns 0 when nothing is returned", () => {
    expect(noiseRate(["x"], [], 5)).toBe(0);
  });
});

describe("percentile", () => {
  it("interpolates linearly (numpy 'linear' convention)", () => {
    expect(percentile([10, 20, 30, 40], 50)).toBe(25);
    expect(percentile([10, 20, 30, 40], 95)).toBeCloseTo(38.5);
  });
  it("handles empty and single-value input", () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([7], 95)).toBe(7);
  });
});

describe("mean", () => {
  it("averages values and returns 0 for empty input", () => {
    expect(mean([1, 2, 3])).toBe(2);
    expect(mean([])).toBe(0);
  });
});

describe("HELD_OUT_FROM", () => {
  it("splits the shipped corpus into 16 tuning queries and 5 held-out ones", () => {
    expect(HELD_OUT_FROM).toBe(16);
  });
});

describe("scorePoolByLabel", () => {
  it("pools scores by each query's own labels, skipping unlabeled ids", () => {
    const pool = scorePoolByLabel([
      { relevant: ["a"], noise: ["b"], scores: [{ id: "a", score: 3 }, { id: "b", score: 0 }, { id: "c", score: 2 }] },
      { relevant: ["b"], noise: ["a"], scores: [{ id: "b", score: 2 }, { id: "a", score: 1 }] },
    ]);
    // Same ids on both sides under different queries: (query, label) is the key.
    expect(pool.relevant).toEqual([3, 2]);
    expect(pool.noise).toEqual([0, 1]);
  });

  it("returns empty pools when no scores are captured", () => {
    expect(scorePoolByLabel([{ relevant: ["a"], noise: ["b"], scores: [] }])).toEqual({ relevant: [], noise: [] });
  });
});

describe("separationPasses", () => {
  it("passes only when relevant mean is strictly above noise mean", () => {
    expect(separationPasses({ relevant: [2, 3], noise: [0, 1] })).toBe(true);
    expect(separationPasses({ relevant: [2], noise: [2] })).toBe(false);
    expect(separationPasses({ relevant: [1], noise: [2] })).toBe(false);
  });

  it("fails when either side is empty", () => {
    expect(separationPasses({ relevant: [], noise: [0] })).toBe(false);
    expect(separationPasses({ relevant: [2], noise: [] })).toBe(false);
    expect(separationPasses({ relevant: [], noise: [] })).toBe(false);
  });
});

describe("heldOutScores", () => {
  const queries = [
    { relevant: ["a"], noise: ["b"] },
    { relevant: ["c"], noise: ["d"] },
    { relevant: ["e"], noise: ["f"] },
  ];
  it("pairs held-out queries with scores at the same offset", () => {
    const scores = new Map([[1, [{ id: "f", score: 0 }]], [2, [{ id: "e", score: 3 }]]]);
    expect(heldOutScores(queries, 1, scores)).toEqual([
      { relevant: ["c"], noise: ["d"], scores: [{ id: "f", score: 0 }] },
      { relevant: ["e"], noise: ["f"], scores: [{ id: "e", score: 3 }] },
    ]);
  });
  it("yields an empty score list when a query captured nothing", () => {
    expect(heldOutScores(queries, 1, new Map())).toEqual([
      { relevant: ["c"], noise: ["d"], scores: [] },
      { relevant: ["e"], noise: ["f"], scores: [] },
    ]);
  });
});

describe("gateMisses", () => {
  const targets = { recallAtK: 0.8, noiseRate: 0.25, precisionAtK: 0.25 };
  const good = { recallAtK: 0.9, precisionInTopK: 0.3, noiseRate: 0.01, embedFailures: 0, rerankFailures: 0 };
  const goodSep = { passes: true, relevant: [3, 3], noise: [0, 0] };
  it("passes with good numbers and clean separation", () => {
    expect(gateMisses(good, targets, 5, goodSep)).toEqual([]);
  });
  it("fails each threshold individually", () => {
    expect(gateMisses({ ...good, recallAtK: 0.7 }, targets, 5, goodSep)).toEqual(["recall@5 0.700 < 0.8"]);
    expect(gateMisses({ ...good, noiseRate: 0.3 }, targets, 5, goodSep)).toEqual(["noise 0.300 > 0.25"]);
    expect(gateMisses({ ...good, precisionInTopK: 0.2 }, targets, 5, goodSep)).toEqual(["precision@5 0.200 < 0.25"]);
  });
  it("fails on a degraded arm even when every metric is in range", () => {
    expect(gateMisses({ ...good, embedFailures: 2 }, targets, 5, goodSep)).toEqual(["full arm embed failures: 2"]);
    expect(gateMisses({ ...good, rerankFailures: 1 }, targets, 5, goodSep)).toEqual(["full arm rerank failures: 1"]);
    expect(gateMisses({ ...good, embedFailures: 1, rerankFailures: 1 }, targets, 5, goodSep)).toEqual([
      "full arm embed failures: 1",
      "full arm rerank failures: 1",
    ]);
  });
  it("fails separation, distinguishing tie from unobservable", () => {
    expect(gateMisses(good, targets, 5, { passes: false, relevant: [2], noise: [2] })).toEqual(["held-out separation 2.000 <= 2.000"]);
    expect(gateMisses(good, targets, 5, { passes: false, relevant: [], noise: [0] })).toEqual(["held-out separation unobservable (one side empty)"]);
  });
});
