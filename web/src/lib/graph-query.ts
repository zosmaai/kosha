import { BadInput } from "./validate";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DEFAULT_LIMIT = 1500;
const MIN_PER_ENTITY = 50;

export interface GraphQuery {
  /** null = every entity. */
  entities: string[] | null;
  limit: number;
  activeOnly: boolean;
}

/** `?entities=id,id&limit=1500&active=0`; ids are validated because they reach SQL as a uuid[]. */
export function parseGraphQuery(params: URLSearchParams): GraphQuery {
  const raw = params.get("entities");
  const entities = raw ? raw.split(",").filter(Boolean) : null;
  if (entities?.some((id) => !UUID.test(id))) throw new BadInput("entities must be uuids");
  const asked = Number(params.get("limit"));
  const limit = Number.isFinite(asked) && asked > 0 ? Math.min(Math.floor(asked), 4000) : DEFAULT_LIMIT;
  return { entities, limit, activeOnly: params.get("active") !== "0" };
}

/** Newest memories kept per entity, so an old archive entity still shows up next to busy ones. */
export function perEntityCap(limit: number, entityCount: number): number {
  return Math.max(MIN_PER_ENTITY, Math.floor(limit / Math.max(1, entityCount)));
}
