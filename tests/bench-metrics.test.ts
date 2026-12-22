import { describe, expect, it } from "vitest";
import {
  HELD_OUT_FROM,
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