export interface GraphEntity { id: string; kind: string; name: string }
export interface GraphMemory {
  id: string; entity_id: string; category: string; content: string; status: string;
  superseded_by: string | null;
  /** Flat columns the SQL also returns. */
  session_id?: string | null; machine?: string | null; cwd?: string | null; model?: string | null; by?: string | null;
  created_at?: string;
}
export interface GraphFilters { entity: string; categories: string[]; activeOnly: boolean }
export interface GraphEdge { from_id: string; to_memory_id: string }

export const CATEGORY_COLORS: Record<string, string> = { fact: "#59d7ff", lesson: "#ff4d8d", howto: "#5cffb1" };
export const KIND_COLORS: Record<string, string> = { human: "#ffc46b", agent: "#b18cff" };
const ENTITY_PALETTE = ["#ffc46b", "#7aa2ff", "#ff7ab8", "#6bffd0", "#b18cff", "#ff9a6b", "#8be0ff", "#d4ff6b"];

/** Stable colour per entity: position among all entities sorted by name, so every view agrees. */
export function entityColors(entities: { id: string; name: string }[]): Record<string, string> {
  const sorted = [...entities].sort((a, b) => a.name.localeCompare(b.name));
  return Object.fromEntries(sorted.map((e, i) => [e.id, ENTITY_PALETTE[i % ENTITY_PALETTE.length]]));
}

/**
 * Pure graph builder: entities + memories rows -> { nodes, links } for 3d-force-graph.
 * filters = { entity: string ("" = all), categories: string[], activeOnly: boolean }
 */
export function buildGraphData(
  data: { entities?: GraphEntity[]; memories?: GraphMemory[]; edges?: GraphEdge[]; entityColors?: Record<string, string> },
  filters: GraphFilters,
) {
  const entities = data.entities ?? [];
  const memories = data.memories ?? [];
  const nameById = new Map(entities.map((e) => [e.id, e.name]));
  const nodes = [];
  const links = [];

  for (const entity of entities) {
    if (filters.entity && filters.entity !== entity.id) continue;
    nodes.push({
      id: `ent:${entity.id}`,
      label: entity.name,
      kind: "entity",
      color: data.entityColors?.[entity.id] ?? KIND_COLORS[entity.kind] ?? "#8b949e",
      val: 14,
      entity,
    });
  }

  const included = new Set();
  for (const mem of memories) {
    if (filters.activeOnly && mem.status !== "active") continue;
    if (!filters.categories.includes(mem.category)) continue;
    if (filters.entity && mem.entity_id !== filters.entity) continue;
    included.add(mem.id);
    nodes.push({
      id: `mem:${mem.id}`,
      label: mem.content.slice(0, 80),
      kind: "memory",
      color: CATEGORY_COLORS[mem.category] ?? "#8b949e",
      val: 3,
      memory: mem,
      entityName: nameById.get(mem.entity_id) ?? "?",
    });
    links.push({ source: `ent:${mem.entity_id}`, target: `mem:${mem.id}`, kind: "belongs" });
  }

  // supersede edges only when both endpoints survive the filters
  for (const mem of memories) {
    if (!mem.superseded_by) continue;
    if (!included.has(mem.id) || !included.has(mem.superseded_by)) continue;
    links.push({ source: `mem:${mem.id}`, target: `mem:${mem.superseded_by}`, kind: "supersede" });
  }

  // related edges only when both endpoints survive the filters
  for (const edge of data.edges ?? []) {
    if (!included.has(edge.from_id) || !included.has(edge.to_memory_id)) continue;
    links.push({ source: `mem:${edge.from_id}`, target: `mem:${edge.to_memory_id}`, kind: "related" });
  }

  return { nodes, links };
}
