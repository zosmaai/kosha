/**
 * Touchpoint C — relevance reranker. One score question per hit against a
 * fixed rubric, one decide() call. Never filters itself: recall() applies
 * the minScore floor (src/recall.ts) and breaks ties by RRF order.
 */
import { decisionTarget, decide, type DecisionQuestion } from "./decision";

export const RERANK_TEXT_CAP = 500;

// Axis: does the memory contain the knowledge the query asks for? (ZOS-396)
// minScore=2 cuts at the 1↔2 seam, so level 2 carries no "useful context" clause.
const RUBRIC = [
  "irrelevant — contains nothing the query asks for",
  "topically related — shares the query's subject, contains none of the asked-for knowledge",
  "partial — contains some of the asked-for knowledge",
  "direct — contains the asked-for knowledge in full",
  "exact — this is precisely the knowledge the query asks for",
] as const;

/** Two-step decision procedure + boundary guidance at the seam minScore=2 cuts. */
function instructionsFor(query: string, key: string): string {
  return [
    "How relevant is this memory to the query?",
    "",
    // Name this hit's state key: with all hit text in one shared state, drex
    // returns identical scores for unlabelled questions (ZOS-396 blocker).
    `Score the memory labelled ${key} in the state: does it contain knowledge that answers the query?`,
    "1. Identify the knowledge the query asks for.",
    "2. Check whether this memory contains that knowledge.",
    "",
    "Topical similarity alone is not relevance; shared wording must neither raise nor lower the score.",
    "If the memory contains any of the asked-for knowledge it is 2 or higher; if it contains none and only shares the subject it is 1 or lower.",
    "",
    `Query: ${query}`,
  ].join("\n");
}

export interface RerankHit {
  id: string;
  text: string;
}
export type Reranker = (input: { query: string; hits: RerankHit[] }) => Promise<{ id: string; score: number }[]>;

interface ScoreAnswer {
  score: number;
}

export function createReranker(cfg: Parameters<typeof decisionTarget>[0], fetchImpl: typeof fetch = fetch): Reranker {
  const { endpoint, timeoutMs } = decisionTarget(cfg);
  return async ({ query, hits }) => {
    const questions: DecisionQuestion[] = hits.map((hit, i) => ({
      id: `r_${i}`,
      type: "score",
      // The hit text travels once, in state (r_<i>); instructions name the
      // task, query and this hit's state key only (review 13).
      instructions: instructionsFor(query, `r_${i}`),
      criteria: [...RUBRIC],
    }));
    const state = hits
      // Collapse newlines: a memory containing "\nr_1: " must not forge a label line in state.
      .map((hit, i) => `r_${i}: ${hit.text.replace(/\s*\n\s*/g, " ").slice(0, RERANK_TEXT_CAP)}`)
      .join("\n");
    const answers = await decide(endpoint, timeoutMs, state, questions, fetchImpl);
    return hits.map((hit, i) => ({ id: hit.id, score: (answers[`r_${i}`] as ScoreAnswer).score }));
  };
}
