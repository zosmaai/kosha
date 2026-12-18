import { CATEGORIES, type Category } from "@kosha/types";

export class BadInput extends Error {}

export interface RememberBody {
  category: Category;
  content: string;
  entity?: string;
  kind?: "human" | "agent";
  provenance: { session_id: string | null; machine: string; cwd: string; model: string | null };
}

const MAX = 500;

export function str(value: unknown, field: string, max = MAX): string {
  if (typeof value !== "string") throw new BadInput(`${field} must be a string`);
  if (value.length > max) throw new BadInput(`${field} must be at most ${max} characters`);
  return value;
}

/** A JSON body must be a plain object — null/arrays/scalars are 400s, not TypeErrors. */
function objectBody(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BadInput(`${name} body must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

/** The regex alone accepts 2026-13-45, which Postgres rejects with a 500. Shared with the MCP recall schema. */
export function validSince(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  // Date.parse("2026-02-30") rolls over to Mar 2 instead of returning NaN —
  // only a UTC round-trip catches impossible calendar days Postgres would reject.
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function parseRemember(input: unknown): RememberBody {
  const body = objectBody(input, "remember");
  const category = body.category;
  if (typeof category !== "string" || !CATEGORIES.includes(category as Category)) {
    throw new BadInput(`category must be one of ${CATEGORIES.join(", ")}`);
  }
  const content = str(body.content, "content", 4000).trim();
  if (!content) throw new BadInput("content is empty");
  const provenance = (body.provenance ?? {}) as Record<string, unknown>;
  const clean = {
    session_id: provenance.session_id === null || provenance.session_id === undefined ? null : str(provenance.session_id, "provenance.session_id"),
    machine: str(provenance.machine ?? "web", "provenance.machine"),
    cwd: str(provenance.cwd ?? "", "provenance.cwd"),
    model: provenance.model === null || provenance.model === undefined ? null : str(provenance.model, "provenance.model"),
  };
  const out: RememberBody = { category: category as Category, content, provenance: clean };
  if (body.entity !== undefined) {
    const entity = str(body.entity, "entity", 200).trim();
    if (!entity) throw new BadInput("entity is empty");
    out.entity = entity;
  }
  if (body.kind === "human" || body.kind === "agent") out.kind = body.kind;
  return out;
}

export function parseRecall(url: URL): { query: string; entity?: string; category?: Category; kind?: "human" | "agent"; since?: string; rerank?: boolean; limit: number } {
  const query = (url.searchParams.get("q") ?? "").trim();
  if (!query) throw new BadInput("q is required");
  const rawLimit = Number(url.searchParams.get("limit") ?? 10);
  const limit = Math.min(50, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 10));
  const entity = url.searchParams.get("entity")?.trim() || undefined;
  const rawCategory = url.searchParams.get("category");
  const category = rawCategory && CATEGORIES.includes(rawCategory as Category) ? (rawCategory as Category) : undefined;
  const kind = url.searchParams.get("kind")?.trim();
  if (kind && kind !== "human" && kind !== "agent") throw new BadInput("kind must be human or agent");
  const since = url.searchParams.get("since")?.trim() || undefined;
  if (since && !validSince(since)) {
    throw new BadInput("since must be an ISO date (YYYY-MM-DD)");
  }
  const rerank = url.searchParams.get("rerank")?.trim();
  if (rerank && rerank !== "0" && rerank !== "1") throw new BadInput("rerank must be 0 or 1");
  return { query, entity, category, kind: kind as "human" | "agent" | undefined, since, rerank: rerank === "1" ? true : rerank === "0" ? false : undefined, limit };
}

export function parseCapture(input: unknown): {
  turns: { role: "user" | "assistant"; text: string }[];
  provenance: { session_id: string | null; machine: string };
} {
  const body = objectBody(input, "capture");
  const rawTurns = Array.isArray(body.turns) ? body.turns : null;
  if (!rawTurns || rawTurns.length === 0 || rawTurns.length > 20) throw new BadInput("turns must be 1..20 items");
  const turns = rawTurns.map((turn, index) => {
    const item = turn as Record<string, unknown>;
    if ((item.role !== "user" && item.role !== "assistant") || typeof item.text !== "string") {
      throw new BadInput(`turns[${index}] must be {role: user|assistant, text: string}`);
    }
    // 4000 is the server-side contract cap. Harness adapters (sync.mjs) already
    // truncate prompt/reply to 4000 before sending, so this never fires for them.
    if (item.text.length > 4000) throw new BadInput(`turns[${index}].text must be at most 4000 characters`);
    return { role: item.role as "user" | "assistant", text: item.text };
  });
  const provenance = (body.provenance ?? {}) as Record<string, unknown>;
  const sessionId =
    provenance.session_id === null || provenance.session_id === undefined
      ? null
      : str(provenance.session_id, "provenance.session_id", 200);
  // Cap at 200 like the other provenance fields; invalid/missing falls back to "capture".
  const rawMachine = provenance.machine;
  const machine = typeof rawMachine === "string" && rawMachine && rawMachine.length <= 200 ? rawMachine : "capture";
  return { turns, provenance: { session_id: sessionId, machine } };
}

export function parseBio(input: unknown): string {
  const body = objectBody(input, "bio");
  // Empty bio is allowed: it clears the bio.
  return str(body.bio, "bio", 1000).trim();
}