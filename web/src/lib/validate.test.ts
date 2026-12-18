import { describe, expect, it } from "vitest";
import { BadInput, parseBio, parseCapture, parseRecall, parseRemember, validSince } from "./validate";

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

  it("accepts kind and rejects unknown kinds", () => {
    expect(parseRecall(new URL("http://x/api/recall?q=a&kind=human")).kind).toBe("human");
    expect(() => parseRecall(new URL("http://x/api/recall?q=a&kind=robot"))).toThrow(BadInput);
  });

  it("accepts an ISO since and rejects malformed dates", () => {
    expect(parseRecall(new URL("http://x/api/recall?q=a&since=2026-01-01")).since).toBe("2026-01-01");
    expect(() => parseRecall(new URL("http://x/api/recall?q=a&since=yesterday"))).toThrow(BadInput);
    // The regex alone accepts 2026-13-45, which Postgres would reject with a 500.
    expect(() => parseRecall(new URL("http://x/api/recall?q=a&since=2026-13-45"))).toThrow(BadInput);
  });

  it("maps the rerank flag", () => {
    expect(parseRecall(new URL("http://x/api/recall?q=a&rerank=0")).rerank).toBe(false);
    expect(parseRecall(new URL("http://x/api/recall?q=a&rerank=1")).rerank).toBe(true);
    expect(parseRecall(new URL("http://x/api/recall?q=a")).rerank).toBeUndefined();
    expect(() => parseRecall(new URL("http://x/api/recall?q=a&rerank=yes"))).toThrow(BadInput);
  });
});

describe("parseCapture", () => {
  const turn = { role: "user", text: "hello" };

  it("accepts a happy-path body", () => {
    expect(parseCapture({ turns: [turn], provenance: { machine: "pi", session_id: "s1" } })).toEqual({
      turns: [turn],
      provenance: { session_id: "s1", machine: "pi" },
    });
  });

  it("rejects more than 20 turns and empty turns", () => {
    expect(() => parseCapture({ turns: Array.from({ length: 21 }, () => turn) })).toThrow(BadInput);
    expect(() => parseCapture({ turns: [] })).toThrow(BadInput);
  });

  it("rejects a bad role", () => {
    expect(() => parseCapture({ turns: [{ role: "system", text: "x" }] })).toThrow(BadInput);
  });

  it("rejects oversized text", () => {
    expect(() => parseCapture({ turns: [{ role: "user", text: "x".repeat(4001) }] })).toThrow(/4000/);
  });

  it("rejects an oversized session_id and defaults machine", () => {
    expect(() => parseCapture({ turns: [turn], provenance: { session_id: "s".repeat(201) } })).toThrow(/200/);
    expect(parseCapture({ turns: [turn] }).provenance.machine).toBe("capture");
    expect(parseCapture({ turns: [turn], provenance: { session_id: null } }).provenance.session_id).toBeNull();
  });

  it("caps provenance.machine at 200 and falls back to capture", () => {
    expect(parseCapture({ turns: [turn], provenance: { machine: "m".repeat(201) } }).provenance.machine).toBe("capture");
    expect(parseCapture({ turns: [turn], provenance: { machine: "pi" } }).provenance.machine).toBe("pi");
  });
});

describe("object-body guards", () => {
  it("rejects non-object bodies instead of throwing TypeError", () => {
    expect(() => parseBio(null)).toThrow(BadInput);
    expect(() => parseBio("x")).toThrow(BadInput);
    expect(() => parseCapture(null)).toThrow(BadInput);
    expect(() => parseCapture([])).toThrow(BadInput);
    expect(() => parseRemember(null)).toThrow(BadInput);
  });
});

describe("validSince", () => {
  it("accepts real calendar dates and rejects regex-only fakes", () => {
    expect(validSince("2026-01-01")).toBe(true);
    expect(validSince("2024-02-29")).toBe(true);
    expect(validSince("2026-13-45")).toBe(false);
    expect(validSince("2026-02-30")).toBe(false);
    expect(validSince("yesterday")).toBe(false);
  });
});

describe("parseBio", () => {
  it("trims and accepts clearing", () => {
    expect(parseBio({ bio: "  books  " })).toBe("books");
    expect(parseBio({ bio: "" })).toBe("");
  });

  it("rejects missing and oversized bios", () => {
    expect(() => parseBio({})).toThrow(BadInput);
    expect(() => parseBio({ bio: "x".repeat(1001) })).toThrow(/1000/);
  });
});