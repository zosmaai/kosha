import type { Judge } from "./llm";
import { createDecisionJudge } from "./decision-judge";
import { createReranker, type Reranker } from "./reranker";
import { createValidator, type Validator } from "./validator";
import type { KoshaConfig } from "./config";

export interface DecisionDeps {
  validate?: Validator;
  judge?: Judge;
  rerank?: Reranker;
}

/** The three touchpoints in one place; an unset endpoint disables the layer. */
export function createDecisionDeps(cfg: KoshaConfig, fetchImpl?: typeof fetch): DecisionDeps {
  if (!cfg.decisionEndpoint) return {};
  const fetch = fetchImpl ?? globalThis.fetch;
  return {
    validate: createValidator(cfg, fetch),
    judge: createDecisionJudge(cfg, fetch),
    rerank: createReranker(cfg, fetch),
  };
}
