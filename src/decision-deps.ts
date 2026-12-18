import type { Judge } from "./llm";
import { createDecisionJudge } from "./decision-judge";
import { createReranker, type Reranker } from "./reranker";
import { createFallbackValidator, createValidator, type Validator } from "./validator";
import type { KoshaConfig } from "./config";

export interface DecisionDeps {
  validate?: Validator;
  judge?: Judge;
  rerank?: Reranker;
}

/** The three touchpoints in one place. The decision endpoint is the precision
 *  upgrade; without it the chat-LLM fallback validator still gates writes
 *  (owner decision 2026-12-18), so a default install validates out of the box. */
export function createDecisionDeps(cfg: KoshaConfig, fetchImpl?: typeof fetch): DecisionDeps {
  const fetch = fetchImpl ?? globalThis.fetch;
  if (!cfg.decisionEndpoint) return { validate: createFallbackValidator(cfg, fetch) };
  return {
    validate: createValidator(cfg, fetch),
    judge: createDecisionJudge(cfg, fetch),
    rerank: createReranker(cfg, fetch),
  };
}
