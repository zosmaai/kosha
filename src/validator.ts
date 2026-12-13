/**
 * Touchpoint A — durable-memory gate. Per remembered memory: one noul
 * (durability, reused distill criteria) plus one choice (category, reused
 * category description, overrides the caller's category only at confidence
 * >= 0.5). Batch-shaped; one decide() call per batch.
 */
import { decisionTarget, decide, type DecisionQuestion } from "./decision";
import { DURABILITY_CRITERIA } from "./llm";
import { CATEGORY_DESCRIPTION, CATEGORIES, type Category } from "./types";

export const DURABILITY_MIN = 0.5;
export const CATEGORY_OVERRIDE_MIN_CONFIDENCE = 0.5;

export interface ValidateItem {
  category: Category;
  content: string;
}
export interface ValidateResult {
  keep: boolean;
  category: Category;
  probability: number;
}

export type Validator = (items: ValidateItem[]) => Promise<ValidateResult[]>;

interface NoulAnswer {
  noul: number;
}
interface ChoiceAnswer {
  choice: string;
  confidence: number;
}

export function createValidator(cfg: Parameters<typeof decisionTarget>[0], fetchImpl: typeof fetch = fetch): Validator {
  const { endpoint, timeoutMs } = decisionTarget(cfg);
  return async (items) => {
    if (items.length === 0) return [];
    const questions: DecisionQuestion[] = [];
    items.forEach((item, i) => {
      questions.push(
        {
          id: `durable_${i}`,
          type: "noul",
          instructions: `Is this memory durable?\n\n${DURABILITY_CRITERIA}\n\nMemory: ${item.content}`,
        },
        {
          id: `category_${i}`,
          type: "choice",
          instructions: `Pick the best category for this memory.\n\n${CATEGORY_DESCRIPTION}\n\nMemory: ${item.content}`,
          criteria: Object.fromEntries(CATEGORIES.map((c) => [c, null])),
        },
      );
    });
    const state = items.map((item, i) => `item_${i} [${item.category}]: ${item.content}`).join("\n");
    const answers = await decide(endpoint, timeoutMs, state, questions, fetchImpl);
    return items.map((item, i) => {
      const durability = (answers[`durable_${i}`] as NoulAnswer).noul;
      const choice = answers[`category_${i}`] as ChoiceAnswer;
      return {
        keep: durability >= DURABILITY_MIN,
        // decide() validated choice ∈ criteria, so it is always a Category.
        category: choice.confidence >= CATEGORY_OVERRIDE_MIN_CONFIDENCE ? (choice.choice as Category) : item.category,
        probability: durability,
      };
    });
  };
}
