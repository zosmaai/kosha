import { describe, expect, it } from "vitest";
import { generateScaleCorpus } from "../scripts/scale-gen";

const OPTS = { memories: 480, queries: 24, seed: 42 };

describe("scale-gen", () => {
  it("is deterministic for the same seed", () => {
    expect(generateScaleCorpus(OPTS)).toEqual(generateScaleCorpus(OPTS));
  });

  it("differs for a different seed", () => {
    const a = generateScaleCorpus({ ...OPTS, seed: 1 });
    const b = generateScaleCorpus({ ...OPTS, seed: 2 });
    expect(a.memories.map((m) => m.content)).not.toEqual(b.memories.map((m) => m.content));
  });

  it("produces the requested counts with unique keys and entity names", () => {
    const c = generateScaleCorpus(OPTS);
    expect(c.memories).toHaveLength(480);
    expect(c.queries).toHaveLength(24);
    expect(new Set(c.memories.map((m) => m.key)).size).toBe(480);
    expect(new Set(c.entities.map((e) => e.name)).size).toBe(c.entities.length);
    expect(c.entities.length).toBeGreaterThanOrEqual(8);
  });

  it("keeps edges canonical, deduped, and referencing real memories", () => {
    const c = generateScaleCorpus(OPTS);
    const keys = new Set(c.memories.map((m) => m.key));
    expect(c.edges.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    for (const e of c.edges) {
      expect(keys.has(e.from)).toBe(true);
      expect(keys.has(e.to)).toBe(true);
      expect(e.from < e.to).toBe(true);
      const pair = `${e.from}>${e.to}`;
      expect(seen.has(pair)).toBe(false);
      seen.add(pair);
    }
  });

  it("labels queries with real, disjoint relevant and noise keys", () => {
    const c = generateScaleCorpus(OPTS);
    const entityNames = new Set(c.entities.map((e) => e.name));
    const byKey = new Set(c.memories.map((m) => m.key));
    const keyToEntity = new Map(c.memories.map((m) => [m.key, m.entity]));
    let scoped = 0;
    for (const q of c.queries) {
      expect(q.relevant.length).toBeGreaterThan(0);
      for (const k of q.relevant) expect(byKey.has(k)).toBe(true);
      for (const k of q.noise) {
        expect(byKey.has(k)).toBe(true);
        expect(q.relevant).not.toContain(k);
      }
      if (q.entity) {
        scoped += 1;
        expect(entityNames.has(q.entity)).toBe(true);
        // A scoped relevant label must live under the query's entity filter,
        // or the filter hides it and recall is capped by construction.
        for (const k of q.relevant) expect(keyToEntity.get(k)).toBe(q.entity);
      }
    }
    expect(scoped).toBeGreaterThan(0); // half the queries are entity-scoped
  });

  it("marks a small superseded fraction with valid replacements", () => {
    const c = generateScaleCorpus(OPTS);
    const sup = c.memories.filter((m) => m.superseded_by !== null);
    const keys = new Set(c.memories.map((m) => m.key));
    expect(sup.length).toBeGreaterThan(0);
    expect(sup.length / c.memories.length).toBeLessThan(0.1);
    for (const m of sup) expect(keys.has(m.superseded_by as string)).toBe(true);
  });

  // Regression tests for the 1M recall@5=0 defects (option A redesign).
  it("uses only query words that appear in the relevant memory content", () => {
    // websearch_to_tsquery ANDs every query word: a word absent from the
    // memory content zeroes the FTS arm (the 1M run matched 0 rows).
    const c = generateScaleCorpus(OPTS);
    const contentOf = new Map(c.memories.map((m) => [m.key, m.content.toLowerCase()]));
    for (const q of c.queries) {
      const words = q.query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      expect(words.length).toBeGreaterThan(0);
      for (const w of words) {
        for (const k of q.relevant) expect(contentOf.get(k)!.includes(w)).toBe(true);
      }
    }
  });

  it("gives every query a word that identifies exactly its relevant memories", () => {
    // At ~41k near-identical memories per topic the relevant labels must be
    // distinctive, not tied with the cluster: some query word must hit exactly
    // the relevant set (per-cluster anchor). OPTS is 1 query per cluster, so
    // the anchor set equals the relevant set.
    const c = generateScaleCorpus(OPTS);
    for (const q of c.queries) {
      const words = q.query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      const identifies = words.some((w) => {
        const hits = c.memories.filter((m) => m.content.toLowerCase().includes(w));
        return hits.length === q.relevant.length && q.relevant.every((k) => hits.some((m) => m.key === k));
      });
      expect(identifies).toBe(true);
    }
  });

  it("rejects invalid options", () => {
    expect(() => generateScaleCorpus({ memories: 0, queries: 1, seed: 1 })).toThrow();
    expect(() => generateScaleCorpus({ memories: 99, queries: 1, seed: 1 })).toThrow();
    expect(() => generateScaleCorpus({ memories: 100, queries: 0, seed: 1 })).toThrow();
    expect(() => generateScaleCorpus({ memories: 100, queries: 1, seed: 1.5 })).toThrow();
  });
});