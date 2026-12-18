/**
 * Touchpoint C — relevance reranker. One score question per hit against a
 * fixed rubric, one decide() call. Never filters itself: recall() applies
 * the minScore floor (src/recall.ts) and breaks ties by RRF order.
 */
import { decisionTarget, decide, type DecisionQuestion } from "./decision";

export const RERANK_TEXT_CAP = 500;

const RUBRIC = [
  "no lexical overlap",
  "topic overlap but different knowledge",
  "same topic, useful context",
  "directly answers the query",
  "this is the thing being asked for",
] as const;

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
      // task and query only (review 13).
      instructions: `How relevant is this memory to the query?\n\nQuery: ${query}`,
      criteria: [...RUBRIC],
    }));
    const state = hits.map((hit, i) => `r_${i}: ${hit.text.slice(0, RERANK_TEXT_CAP)}`).join("\n");
    const answers = await decide(endpoint, timeoutMs, state, questions, fetchImpl);
    return hits.map((hit, i) => ({ id: hit.id, score: (answers[`r_${i}`] as ScoreAnswer).score }));
  };
}
