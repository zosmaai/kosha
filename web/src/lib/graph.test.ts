import { describe, expect, it } from "vitest";
import { buildGraphData } from "./graph";

const entities = [
  { id: "e1", kind: "human", name: "arjun" },
  { id: "e2", kind: "agent", name: "pm-agent" },
];
const memories = [
  { id: "m1", entity_id: "e1", category: "fact", content: "one", status: "active", superseded_by: null },
  { id: "m2", entity_id: "e1", category: "lesson", content: "two", status: "superseded", superseded_by: "m3" },
  { id: "m3", entity_id: "e2", category: "howto", content: "three", status: "active", superseded_by: null },
];
const all = { entity: "", categories: ["fact", "lesson", "howto"], activeOnly: false };

describe("buildGraphData", () => {
  it("builds entity and memory nodes with belongs links", () => {
    const { nodes, links } = buildGraphData({ entities, memories }, all);
    expect(nodes.map((n) => n.id).sort()).toEqual(["ent:e1", "ent:e2", "mem:m1", "mem:m2", "mem:m3"]);
    expect(nodes.find((n) => n.id === "ent:e1")?.color).toMatch(/^#/);
    expect(links).toContainEqual({ source: "ent:e1", target: "mem:m1", kind: "belongs" });
    expect(links.find((l) => l.kind === "supersede")).toMatchObject({ source: "mem:m2", target: "mem:m3" });
  });

  it("hides superseded memories and their edges when activeOnly", () => {
    const { nodes, links } = buildGraphData({ entities, memories }, { ...all, activeOnly: true });
    expect(nodes.map((n) => n.id)).not.toContain("mem:m2");
    expect(links.some((l) => l.kind === "supersede")).toBe(false);
  });

  it("applies category and entity filters", () => {
    const byCategory = buildGraphData({ entities, memories }, { ...all, categories: ["fact"] });
    expect(byCategory.nodes.map((n) => n.id)).toEqual(["ent:e1", "ent:e2", "mem:m1"]);

    const byEntity = buildGraphData({ entities, memories }, { ...all, entity: "e2" });
    expect(byEntity.nodes.map((n) => n.id)).toEqual(["ent:e2", "mem:m3"]);
    expect(byEntity.links).toEqual([{ source: "ent:e2", target: "mem:m3", kind: "belongs" }]);
  });

  it("drops supersede edges when either endpoint is filtered out", () => {
    // m2 (superseded) hidden by activeOnly, m3 kept: no orphan edge to a missing node
    const { links } = buildGraphData({ entities, memories }, { ...all, activeOnly: true, categories: ["fact", "lesson", "howto"] });
    expect(links.every((l) => l.kind === "belongs")).toBe(true);
  });

  it("adds related links when both endpoints are included", () => {
    const { links } = buildGraphData(
      { entities, memories, edges: [{ from_id: "m1", to_memory_id: "m3" }] },
      all,
    );
    expect(links).toContainEqual({ source: "mem:m1", target: "mem:m3", kind: "related" });
  });

  it("hides related links when an endpoint is filtered out", () => {
    const { links } = buildGraphData(
      { entities, memories, edges: [{ from_id: "m2", to_memory_id: "m3" }] },
      { ...all, activeOnly: true },
    );
    expect(links.some((l) => l.kind === "related")).toBe(false);
  });
});
