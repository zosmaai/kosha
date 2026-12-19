import { normalizeName } from "@kosha/entities";
import { parseSchedule, type SourceSchedule } from "@kosha/schedule";
import { BadInput } from "./validate";

export interface SourceInput {
  adapter: string;
  entity: string;
  config: Record<string, unknown>;
  secret?: string;
  enabled?: boolean;
  schedule?: SourceSchedule;
}

function objectField(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new BadInput(`${field} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

export function parseSourceInput(input: unknown): SourceInput {
  const body = objectField(input, "body");
  const adapter = body.adapter;
  if (typeof adapter !== "string" || !adapter.trim()) throw new BadInput("adapter is required");
  const entityRaw = body.entity;
  if (typeof entityRaw !== "string" || !entityRaw.trim()) throw new BadInput("entity is required");
  const config = body.config === undefined ? {} : objectField(body.config, "config");
  let secret: string | undefined;
  if (body.secret !== undefined) {
    if (typeof body.secret !== "string" || !body.secret.trim() || body.secret.length > 200) {
      throw new BadInput("secret must be a non-empty string (at most 200 chars)");
    }
    secret = body.secret.trim();
  }
  if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
    throw new BadInput("enabled must be a boolean");
  }
  let schedule: SourceSchedule | undefined;
  if (body.schedule !== undefined) {
    try {
      schedule = parseSchedule(body.schedule);
    } catch (error) {
      throw new BadInput(error instanceof Error ? error.message : String(error));
    }
  }
  return {
    adapter: adapter.trim(),
    entity: normalizeName(entityRaw),
    config,
    ...(secret ? { secret } : {}),
    ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
    ...(schedule ? { schedule } : {}),
  };
}

export function parseSourcePatch(input: unknown): {
  config?: Record<string, unknown>;
  secret?: string | null;
  enabled?: boolean;
  schedule?: SourceSchedule;
} {
  const body = objectField(input, "body");
  const patch: { config?: Record<string, unknown>; secret?: string | null; enabled?: boolean; schedule?: SourceSchedule } = {};
  if (body.config !== undefined) patch.config = objectField(body.config, "config");
  if (body.secret !== undefined) {
    if (body.secret !== null && (typeof body.secret !== "string" || !body.secret.trim() || body.secret.length > 200)) {
      throw new BadInput("secret must be null or a non-empty string (at most 200 chars)");
    }
    patch.secret = body.secret === null ? null : (body.secret as string).trim();
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") throw new BadInput("enabled must be a boolean");
    patch.enabled = body.enabled;
  }
  if (body.schedule !== undefined) {
    try {
      patch.schedule = parseSchedule(body.schedule);
    } catch (error) {
      throw new BadInput(error instanceof Error ? error.message : String(error));
    }
  }
  if (Object.keys(patch).length === 0) throw new BadInput("nothing to update (config, secret, enabled, schedule)");
  return patch;
}