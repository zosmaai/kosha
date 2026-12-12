import type { KoshaConfig } from "./config";
import { vectorLiteral, type Db } from "./db";
import type { Embedder } from "./embed";
import { resolveEntity, type EntityKind } from "./entities";
import type { Judge, Verdict } from "./llm";
import type { Category } from "./types";

export interface Provenance {
  session_id: string | null;
  machine: string;
  cwd: string;
  model: string | null;
  by?: string;
  dedup: "run" | "skipped";
}

export interface RememberInput {
  category: Category;
  content: string;
  entity?: string;
  kind?: EntityKind;
}

export type RememberResult =
  | { action: "inserted"; id: string }
  | { action: "superseded"; id: string; superseded_ids: string[] }
  | { action: "duplicate"; id: string };

export interface RememberDeps {
  db: Db;
  cfg: KoshaConfig;
  embed: Embedder;
  judge: Judge;
  provenance: Omit<Provenance, "dedup">;
}

/**
 * The gated write path. Embedding failures are fatal (the column is NOT NULL);
 * a failed judge fails open — a possible duplicate beats a lost memory.
 */
export async function remember(deps: RememberDeps, input: RememberInput): Promise<RememberResult> {
  const { db, cfg } = deps;
  const content = input.content.trim();
  if (!content) throw new Error("memory content is empty");

  const entity = input.entity ?? cfg.self;
  if (!entity) throw new Error("no entity");
  const entityId = await resolveEntity(db, entity, cfg.agentNames, input.kind);
  const vector = await deps.embed(content);

  const candidates = await db.query<{ id: string; content: string; category: string }>(
    `SELECT id, content, category FROM memories
     WHERE entity_id = $1 AND status = 'active'
     ORDER BY embedding <=> $2::vector
     LIMIT 8`,
    [entityId, vectorLiteral(vector)],
  );

  let verdict: Verdict = { action: "insert" };
  let dedup: Provenance["dedup"] = "run";
  if (candidates.length > 0) {
    try {
      verdict = await deps.judge({ content, category: input.category, candidates });
    } catch {
      dedup = "skipped";
    }
  }
  const provenance: Provenance = { ...deps.provenance, dedup };

  if (verdict.action === "duplicate") {
    return { action: "duplicate", id: verdict.id };
  }
  const supersedeIds = verdict.action === "supersede" ? verdict.ids : [];

  return db.transaction(async (tx) => {
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO memories (entity_id, category, content, embedding, provenance)
       VALUES ($1, $2, $3, $4::vector, $5::jsonb)
       RETURNING id`,
      [entityId, input.category, content, vectorLiteral(vector), JSON.stringify(provenance)],
    );
    const id = inserted[0].id;
    if (supersedeIds.length === 0) return { action: "inserted" as const, id };

    await tx.query(
      `UPDATE memories SET status = 'superseded', superseded_by = $1, updated_at = now()
       WHERE id = ANY($2::uuid[]) AND status = 'active'`,
      [id, supersedeIds],
    );
    return { action: "superseded" as const, id, superseded_ids: supersedeIds };
  });
}
