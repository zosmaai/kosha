import type { Distiller } from "./llm";
import type { RememberResult } from "./remember";
import type { Category } from "./types";
import type { ValidateItem, Validator } from "./validator";

/** One validate() call per this many candidates — mirrors scripts/backfill.ts
 *  VALIDATE_BATCH (deliberately local there, not exported; keep the two in sync). */
export const VALIDATE_BATCH = 10;

export interface CaptureTurn {
  role: "user" | "assistant";
  text: string;
}

export interface CaptureDeps {
  distill: Distiller;
  validate?: Validator;
  /** One call per surviving candidate; the caller fixes entity + provenance. */
  remember: (category: Category, content: string) => Promise<RememberResult>;
}

export interface CaptureOutcome {
  stored: RememberResult[];
  rejected: number;
}

/**
 * Live capture: distill a turn, validate, drop what fails, remember the rest.
 * Curation invariant: never store unvalidated candidates — no validator means
 * store nothing; a validator outage (throw, or fewer results than sent) drops
 * everything, because remember() alone would keep every candidate when
 * validation fails and an outage must not become a firehose.
 */
export async function captureTurns(deps: CaptureDeps, turns: CaptureTurn[]): Promise<CaptureOutcome> {
  const text = turns
    .filter((turn) => turn.text.trim())
    .map((turn) => `${turn.role}: ${turn.text.trim()}`)
    .join("\n\n");
  if (!text) return { stored: [], rejected: 0 };
  if (!deps.validate) return { stored: [], rejected: 0 };
  const candidates = await deps.distill(text);
  if (candidates.length === 0) return { stored: [], rejected: 0 };
  const validated: { category: Category; content: string }[] = [];
  try {
    for (let i = 0; i < candidates.length; i += VALIDATE_BATCH) {
      const batch = candidates.slice(i, i + VALIDATE_BATCH);
      const results = await deps.validate(batch.map((c) => ({ category: c.category, content: c.content })));
      if (results.length !== batch.length) return { stored: [], rejected: candidates.length };
      batch.forEach((candidate, j) => {
        if (results[j].keep) validated.push({ category: results[j].category, content: candidate.content });
      });
    }
  } catch {
    return { stored: [], rejected: candidates.length };
  }
  const stored: RememberResult[] = [];
  for (const item of validated) stored.push(await deps.remember(item.category, item.content));
  return { stored, rejected: candidates.length - validated.length };
}