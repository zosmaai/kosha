import { describe, expect, it } from "vitest";
import { reciprocalRankFusion } from "../src/rrf.js";

describe("reciprocalRankFusion", () => {
  it("ranks an item found by both searches above one found by only one", () => {
    const fused = reciprocalRankFusion([[{ id: "a" }, { id: "b" }], [{ id: "b" }]], 60);
    expect(fused.map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("scores with 1/(k + rank), rank starting at 1", () => {
    const fused = reciprocalRankFusion([[{ id: "a" }]], 60);
    expect(fused[0].score).toBeCloseTo(1 / 61, 10);
  });

  it("is stable for ties by id", () => {
    const fused = reciprocalRankFusion([[{ id: "b" }], [{ id: "a" }]], 60);
    expect(fused.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("handles one empty list", () => {
    const fused = reciprocalRankFusion([[], [{ id: "a" }, { id: "z" }]], 60);
    expect(fused.map((r) => r.id)).toEqual(["a", "z"]);
  });
});
