import { describe, expect, it } from "vitest";
import { vectorLiteral } from "../src/db.js";

describe("vectorLiteral", () => {
  it("renders a pgvector literal", () => {
    expect(vectorLiteral([0.1, -2, 3.5])).toBe("[0.1,-2,3.5]");
  });

  it("rejects non-finite values", () => {
    expect(() => vectorLiteral([1, Number.NaN])).toThrow(/non-finite/);
    expect(() => vectorLiteral([1, Number.POSITIVE_INFINITY])).toThrow(/non-finite/);
  });
});
