import { normalizeName } from "@kosha/entities";
import { BadInput } from "./validate";

/** Sources config grants domain-wide-delegation impersonation over arbitrary
 *  mailboxes — gate mutations behind KOSHA_ADMIN_EMAILS (comma-separated).
 *  Unset = any signed-in user (single-box default); the CLI `sources` command
 *  remains the local-admin fallback. */
export function isSourcesAdmin(user: { email: string } | null, env: Record<string, string | undefined> = process.env): boolean {
  if (!user) return false;
  const allow = (env.KOSHA_ADMIN_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (allow.length === 0) return true;
  return allow.includes(user.email.toLowerCase());
}

export interface SourceInput {
  adapter: string;
  entity: string;
  config: Record<string, unknown>;
  secret?: string;
  enabled?: boolean;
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
  return {
    adapter: adapter.trim(),
    entity: normalizeName(entityRaw),
    config,
    ...(secret ? { secret } : {}),
    ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
  };
}

export function parseSourcePatch(input: unknown): {
  config?: Record<string, unknown>;
  secret?: string | null;
  enabled?: boolean;
} {
  const body = objectField(input, "body");
  const patch: { config?: Record<string, unknown>; secret?: string | null; enabled?: boolean } = {};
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
  if (Object.keys(patch).length === 0) throw new BadInput("nothing to update (config, secret, enabled)");
  return patch;
}