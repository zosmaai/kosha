import type { Distiller } from "./llm";
import type { RememberResult } from "./remember";
import { chunkText } from "./session";
import type { Category } from "./types";
import type { Validator } from "./validator";

/** One validate() call per this many candidates. */
export const VALIDATE_BATCH = 10;

export interface CaptureTurn {
  role: "user" | "assistant";
  text: string;
}

/** Turns (transcript) or plain text (mail item, doc). Plain text is chunked
 *  internally — callers never chunk (spec §B1). */
export interface CaptureInput {
  turns?: CaptureTurn[];
  text?: string;
}

export interface CaptureDeps {
  distill: Distiller;
  validate?: Validator;
  /** One call per surviving candidate; the caller fixes entity + provenance. */
  remember: (category: Category, content: string) => Promise<RememberResult>;
  /** Optional log sink (backfill logs per-candidate rejects). */
  log?: (line: string) => void;
}

/** Three-way outcome (spec §B1): stored / rejected (validator ran and said
 *  no) / unvalidated (validator absent or outage — never stored, caller keeps
 *  the source for retry). */
export interface CaptureOutcome {
  stored: RememberResult[];
  rejected: number;
  unvalidated: number;
}

function turnsToText(turns: CaptureTurn[]): string {
  return turns
    .filter((turn) => turn.text.trim())
    .map((turn) => `${turn.role}: ${turn.text.trim()}`)
    .join("\n\n");
}

/**
 * Live capture: distill a turn (or plain text), validate, drop what fails,
 * remember the rest. Curation invariant: never store unvalidated candidates —
 * a validator outage (throw, or fewer results than sent) makes the whole call
 * unvalidated, because remember() alone would keep every candidate when
 * validation fails and an outage must not become a firehose.
 */
export async function captureTurns(deps: CaptureDeps, input: CaptureInput): Promise<CaptureOutcome> {
  const source = input.turns?.length ? turnsToText(input.turns) : (input.text ?? "");
  const chunks = chunkText(source);
  if (chunks.length === 0) return { stored: [], rejected: 0, unvalidated: 0 };
  const candidates: { category: Category; content: string }[] = [];
  for (const chunk of chunks) {
    candidates.push(...(await deps.distill(chunk)));
  }
  if (candidates.length === 0) return { stored: [], rejected: 0, unvalidated: 0 };
  if (!deps.validate) return { stored: [], rejected: 0, unvalidated: candidates.length };
  const validated: { category: Category; content: string }[] = [];
  try {
    for (let i = 0; i < candidates.length; i += VALIDATE_BATCH) {
      const batch = candidates.slice(i, i + VALIDATE_BATCH);
      const results = await deps.validate(batch.map((c) => ({ category: c.category, content: c.content })));
      if (results.length !== batch.length) throw new Error("validator returned fewer results than sent");
      batch.forEach((candidate, j) => {
        if (results[j].keep) {
          validated.push({ category: results[j].category, content: candidate.content });
        } else {
          deps.log?.(`[validate] rejected (${results[j].probability.toFixed(2)}): ${candidate.content}`);
        }
      });
    }
  } catch {
    return { stored: [], rejected: 0, unvalidated: candidates.length };
  }
  const stored: RememberResult[] = [];
  for (const item of validated) stored.push(await deps.remember(item.category, item.content));
  return { stored, rejected: candidates.length - validated.length, unvalidated: 0 };
}
