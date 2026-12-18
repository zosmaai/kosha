import { describe, expect, it } from "vitest";
import type { MemoryHit } from "@kosha/types";
import { failure, formatProfile, formatRecall, formatRemember, safeRecall } from "./mcp-format";
import { BadInput } from "./validate";

const hit = (over: Partial<MemoryHit> = {}): MemoryHit => ({
  id: "m1",
  category: "fact",
  content: "Books close on the 5th.",
  entity: "arjun",
  created_at: "2026-12-01T10:00:00.000Z",
  provenance: {},
  ...over,
});

describe("formatRemember", () => {
  it("reports inserts", () => {
    expect(formatRemember({ action: "inserted", id: "m1" })).toBe("Stored memory m1.");
  });

  it("reports a durability rejection without a write", () => {
    expect(formatRemember({ action: "rejected", probability: 0.12 })).toContain("Not stored");
  });

  it("reports a duplicate without a write", () => {
    expect(formatRemember({ action: "duplicate", id: "m1" })).toBe("Already known (memory m1); nothing stored.");
  });

  it("reports one superseded entry in the singular", () => {
    expect(formatRemember({ action: "superseded", id: "m2", superseded_ids: ["m1"] })).toBe(
      "Stored memory m2 and superseded 1 earlier entry: m1.",
    );
  });

  it("reports several superseded entries in the plural", () => {
    expect(formatRemember({ action: "superseded", id: "m3", superseded_ids: ["m1", "m2"] })).toBe(
      "Stored memory m3 and superseded 2 earlier entries: m1, m2.",
    );
  });
});

describe("formatRecall", () => {
  it("says so when nothing matched", () => {
    expect(formatRecall([])).toBe("No company memory matched.");
  });

  it("renders one line per hit with the session when present", () => {
    const text = formatRecall([
      hit({ provenance: { session_id: "s-1" } }),
      hit({ id: "m2", category: "lesson", entity: "pm-agent", content: "Do not rebase shared branches." }),
    ]);
    expect(text).toBe(
      "2 memories:\n" +
        "- [fact] (arjun, 2026-12-01, m1) Books close on the 5th.\n  session: s-1\n" +
        "- [lesson] (pm-agent, 2026-12-01, m2) Do not rebase shared branches.",
    );
  });
});

describe("formatProfile", () => {
  it("groups by category and marks truncation", () => {
    const text = formatProfile({
      entity: "arjun",
      entries: [
        { id: "m2", category: "howto", content: "Ship via prod batch.", created_at: "2026-12-02T00:00:00.000Z", provenance: {} },
        { id: "m1", category: "fact", content: "Books close on the 5th.", created_at: "2026-12-01T00:00:00.000Z", provenance: {} },
      ],
      truncated: true,
    });
    expect(text).toBe(
      "Profile: arjun\n\n## fact\n- (2026-12-01) Books close on the 5th.\n\n## howto\n- (2026-12-02) Ship via prod batch.\n\n(truncated at 200 entries)",
    );
  });

  it("says so when the entity is unknown", () => {
    expect(formatProfile({ entity: "nobody", entries: [], truncated: false })).toBe("No company memory for nobody.");
  });
});

describe("failure", () => {
  it("echoes our own input errors", () => {
    expect(failure("remember", new BadInput("content is empty"))).toBe("kosha remember: content is empty");
  });

  it("hides internal errors", () => {
    expect(failure("remember", new Error("password authentication failed for user brain"))).toBe(
      "kosha remember: internal error",
    );
  });
});

describe("safeRecall", () => {
  it("returns the hit text", async () => {
    expect(await safeRecall(async () => [hit()])).toContain("Books close on the 5th.");
  });

  it("degrades to text instead of throwing", async () => {
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    expect(await safeRecall(async () => { throw timeout; })).toBe("kosha: recall unavailable (TimeoutError)");
  });
});