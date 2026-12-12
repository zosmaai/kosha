import { describe, expect, it } from "vitest";
import { BadInput, parseRecall, parseRemember } from "./validate";

describe("parseRemember", () => {
  it("accepts a minimal body", () => {
    expect(
      parseRemember({ category: "fact", content: "hello", provenance: { machine: "web", session_id: null, cwd: "", model: null } }),
    ).toMatchObject({ category: "fact", content: "hello" });
  });

  it("rejects an unknown category and empty content", () => {
    expect(() => parseRemember({ category: "chat", content: "x", provenance: { machine: "web" } } as never)).toThrow(BadInput);
    expect(() => parseRemember({ category: "fact", content: "  ", provenance: { machine: "web" } } as never)).toThrow(BadInput);
  });

  it("rejects provenance fields over 500 chars", () => {
    expect(() =>
      parseRemember({
        category: "fact",
        content: "x",
        provenance: { machine: "m".repeat(501), session_id: null, cwd: "", model: null },
      } as never),
    ).toThrow(/500/);
  });
});

describe("parseRecall", () => {
  it("clamps the limit and defaults it to 10", () => {
    const url = new URL("http://x/api/recall?q=a");
    expect(parseRecall(url).limit).toBe(10);
    expect(parseRecall(new URL("http://x/api/recall?q=a&limit=999")).limit).toBe(50);
    expect(parseRecall(new URL("http://x/api/recall?q=a&limit=0")).limit).toBe(1);
  });

  it("requires a query", () => {
    expect(() => parseRecall(new URL("http://x/api/recall"))).toThrow(BadInput);
  });
});