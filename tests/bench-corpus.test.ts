import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HELD_OUT_FROM } from "../scripts/bench-metrics";

interface Fixture {
  company: string;
  entities: { name: string; kind: string; bio: string }[];
  memories: { id: string; entity: string; category: string; content: string; superseded_by: string | null }[];
  edges: { from: string; to: string }[];
  queries: { query: string; entity?: string; relevant: string[]; noise: string[] }[];
}

const corpus: Fixture = JSON.parse(
  readFileSync(new URL("./fixtures/bench-corpus.json", import.meta.url), "utf8"),
);

describe("bench corpus fixture", () => {
  it("has unique memory ids", () => {
    const ids = corpus.memories.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("references only known entities with valid kinds", () => {
    const entities = new Map(corpus.entities.map((e) => [e.name, e.kind]));
    expect(entities.size).toBeGreaterThan(0);
    for (const kind of entities.values()) expect(["human", "agent"]).toContain(kind);
    for (const m of corpus.memories) expect(entities.has(m.entity)).toBe(true);
    for (const q of corpus.queries) {
      if (q.entity !== undefined) expect(entities.has(q.entity)).toBe(true);
    }
  });

  it("uses only valid categories", () => {
    for (const m of corpus.memories) expect(["fact", "lesson", "howto"]).toContain(m.category);
  });

  it("has superseded memories that point at active ones and are never labeled relevant", () => {
    const superseded = corpus.memories.filter((m) => m.superseded_by !== null);
    expect(superseded.length).toBeGreaterThan(0);
    for (const s of superseded) {
      const target = corpus.memories.find((m) => m.id === s.superseded_by);
      expect(target, `superseded_by target for ${s.id}`).toBeDefined();
      expect(target!.superseded_by).toBeNull();
      // Seeding resolves superseded_by by content match; identical content would be ambiguous.
      expect(s.content).not.toBe(target!.content);
    }
    const supersededIds = new Set(superseded.map((m) => m.id));
    for (const q of corpus.queries) {
      expect(q.relevant.filter((id) => supersededIds.has(id))).toEqual([]);
    }
  });

  it("gives every tuning query at least two relevant memories", () => {
    for (let i = 0; i < HELD_OUT_FROM; i++) {
      const q = corpus.queries[i];
      expect(q, `query index ${i} missing`).toBeDefined();
      expect(q.relevant.length, q.query).toBeGreaterThanOrEqual(2);
    }
  });

  it("splits into tuning and held-out queries at HELD_OUT_FROM", () => {
    expect(corpus.queries.slice(0, HELD_OUT_FROM)).toHaveLength(HELD_OUT_FROM);
    expect(corpus.queries.length).toBeGreaterThan(HELD_OUT_FROM);
  });

  it("labels every query with existing, disjoint relevant/noise ids", () => {
    const ids = new Set(corpus.memories.map((m) => m.id));
    for (const q of corpus.queries) {
      expect(q.relevant.length).toBeGreaterThan(0);
      for (const id of [...q.relevant, ...q.noise]) expect(ids.has(id)).toBe(true);
      expect(q.relevant.filter((id) => q.noise.includes(id))).toEqual([]);
    }
  });

  it("links only known, distinct memories without duplicate pairs", () => {
    const ids = new Set(corpus.memories.map((m) => m.id));
    const seen = new Set<string>();
    for (const e of corpus.edges) {
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
      expect(e.from).not.toBe(e.to);
      const pair = [e.from, e.to].sort().join("|");
      expect(seen.has(pair)).toBe(false);
      seen.add(pair);
    }
  });
});