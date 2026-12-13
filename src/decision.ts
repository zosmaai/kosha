/**
 * Client for the decision model (`POST <base>/systemone`). Plain fetch, zero
 * new dependencies, strict wire validation: every answer must be present,
 * type-matched, and in range — a NaN score would silently corrupt sorts.
 */
import { DEFAULT_DECISION_TIMEOUT_MS } from "./config";

export type DecisionQuestion =
  | { id: string; type: "noul"; instructions: string }
  | { id: string; type: "choice"; instructions: string; criteria: Record<string, null> }
  | { id: string; type: "score"; instructions: string; criteria: string[] };

/** After any failure, skip calls for this long so a dead endpoint costs one timeout per minute. */
const BREAKER_MS = 60_000;
let breakerOpenUntil = 0;

/** Resolve the decision target from config; throws when the layer is disabled. */
export function decisionTarget(cfg: {
  decisionEndpoint?: string;
  decisionTimeoutMs?: number;
}): { endpoint: string; timeoutMs: number } {
  if (!cfg.decisionEndpoint) throw new Error("decision endpoint not configured");
  return {
    endpoint: cfg.decisionEndpoint,
    timeoutMs: cfg.decisionTimeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS,
  };
}

export async function decide(
  endpoint: string,
  timeoutMs: number,
  state: string,
  questions: DecisionQuestion[],
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  if (Date.now() < breakerOpenUntil) {
    throw new Error("decision endpoint circuit breaker open");
  }
  const url = `${endpoint.replace(/\/+$/, "")}/systemone`;
  // The live server rejects array-shaped questions (400); it wants an id-keyed map.
  const keyedQuestions: Record<string, Record<string, unknown>> = {};
  for (const question of questions) {
    keyedQuestions[question.id] =
      question.type === "noul"
        ? { type: question.type, instructions: question.instructions }
        : { type: question.type, instructions: question.instructions, criteria: question.criteria };
  }
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state, questions: keyedQuestions }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`decision request failed: ${response.status}`);
    const body = (await response.json()) as { answers?: Record<string, unknown> };
    const answers = body.answers;
    if (!answers || typeof answers !== "object") throw new Error("decision response contained no answers");

    const out: Record<string, unknown> = {};
    for (const question of questions) {
      const answer = answers[question.id] as Record<string, unknown> | undefined;
      if (!answer || typeof answer !== "object") {
        throw new Error(`decision answer missing for ${question.id}`);
      }
      if (answer.type !== question.type) {
        throw new Error(`decision answer type mismatch for ${question.id}`);
      }
      if (question.type === "noul") {
        const value = answer.noul;
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
          throw new Error(`decision answer for ${question.id}: noul outside [0,1]`);
        }
      } else if (question.type === "choice") {
        const value = answer.choice;
        // hasOwn, not `in`: Object.prototype keys like "toString" are not choices.
        if (typeof value !== "string" || !Object.hasOwn(question.criteria, value)) {
          throw new Error(`decision answer for ${question.id}: choice not among criteria`);
        }
        if (typeof answer.confidence !== "number" || !Number.isFinite(answer.confidence)) {
          throw new Error(`decision answer for ${question.id}: choice confidence missing`);
        }
      } else {
        const value = answer.score;
        const max = question.criteria.length - 1;
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
          throw new Error(`decision answer for ${question.id}: score outside [0,${max}]`);
        }
      }
      out[question.id] = answer;
    }
    breakerOpenUntil = 0;
    return out;
  } catch (error) {
    breakerOpenUntil = Date.now() + BREAKER_MS;
    throw error;
  }
}
