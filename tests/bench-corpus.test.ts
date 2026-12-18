import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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

  it("has exactly one superseded memory pointing at an active one", () => {
    const superseded = corpus.memories.filter((m) => m.superseded_by !== null);
    expect(superseded.length).toBe(1);
    const target = corpus.memories.find((m) => m.id === superseded[0].superseded_by);
    expect(target).toBeDefined();
    expect(target!.superseded_by).toBeNull();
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