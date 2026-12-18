import { createHash } from "node:crypto";
import type { KoshaConfig } from "./config";
import { vectorLiteral, type Db } from "./db";
import type { Embedder } from "./embed";
import { resolveEntity, type EntityKind } from "./entities";
import type { Judge, Verdict } from "./llm";
import type { Category } from "./types";
import type { Validator } from "./validator";

export interface Provenance {
  session_id: string | null;
  machine: string;
  cwd: string;
  model: string | null;
  by?: string;
  dedup: "run" | "skipped";
  validation?: "run" | "skipped";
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
  | { action: "duplicate"; id: string }
  | { action: "rejected"; probability: number };

export interface RememberDeps {
  db: Db;
  cfg: KoshaConfig;
  embed: Embedder;
  judge: Judge;
  provenance: Omit<Provenance, "dedup">;
  validate?: Validator;
}

/**
 * The gated write path. Embedding failures are fatal (the column is NOT NULL);
 * a failed judge fails open — a possible duplicate beats a lost memory.
 */
export async function remember(deps: RememberDeps, input: RememberInput): Promise<RememberResult> {
  const { db, cfg } = deps;
  const content = input.content.trim();
  if (!content) throw new Error("memory content is empty");

  // Touchpoint A validates before anything is resolved or embedded; a
  // validator failure must never lose the memory.
  let category: Category = input.category;
  // Honour a caller-supplied stamp (backfill validates its chunk itself).
  let validation: Provenance["validation"] = deps.provenance.validation ?? "skipped";
  if (deps.validate) {
    try {
      const [result] = await deps.validate([{ category: input.category, content }]);
      if (!result) throw new Error("validator returned no result");
      validation = "run";
      if (!result.keep) return { action: "rejected", probability: result.probability };
      category = result.category;
    } catch {
      // keep it, unvalidated
    }
  }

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
      verdict = await deps.judge({ content, category, candidates });
    } catch {
      dedup = "skipped";
    }
  }
  const provenance: Provenance = { ...deps.provenance, dedup, validation };

  if (verdict.action === "duplicate") {
    return { action: "duplicate", id: verdict.id };
  }
  const supersedeIds = verdict.action === "supersede" ? verdict.ids : [];

  return db.transaction(async (tx) => {
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO memories (entity_id, category, content, embedding, provenance, content_hash)
       VALUES ($1, $2, $3, $4::vector, $5::jsonb, $6)
       RETURNING id`,
      [
        entityId,
        category,
        content,
        vectorLiteral(vector),
        JSON.stringify(provenance),
        createHash("sha256").update(content).digest("hex"),
      ],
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
