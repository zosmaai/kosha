/**
 * Touchpoint A — durable-memory gate. Per remembered memory: one noul
 * (durability, reused distill criteria) plus one choice (category, reused
 * category description, overrides the caller's category only at confidence
 * >= 0.5). Batch-shaped; one decide() call per batch.
 */
import { decisionTarget, decide, type DecisionQuestion } from "./decision";
import { chatJson, DURABILITY_CRITERIA, type LlmConfig } from "./llm";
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

const FALLBACK_SYSTEM = `You gate candidate memories for a curated company memory.
${DURABILITY_CRITERIA}
${CATEGORY_DESCRIPTION}
For each numbered item, decide durability (probability the memory is durable) and the best category.
Reply with JSON only: {"items":[{"durability":<number 0..1>,"category":"fact|lesson|howto"}]}
One entry per item, in the same order.`;

/**
 * Chat-LLM fallback validator (owner decision 2026-12-18): used when the
 * decision endpoint is unset, so a default install validates out of the box.
 * Fail-closed like the rest: any malformed reply throws — the caller stores
 * nothing and keeps the source for retry. The model's category wins when it
 * is a known Category; otherwise the caller's stands (the chat path has no
 * calibrated confidence to gate an override on).
 */
export function createFallbackValidator(cfg: LlmConfig, fetchImpl: typeof fetch = fetch): Validator {
  return async (items) => {
    if (items.length === 0) return [];
    const state = items.map((item, i) => `item_${i} [${item.category}]: ${item.content}`).join("\n");
    const body = (await chatJson(cfg, FALLBACK_SYSTEM, state, fetchImpl)) as { items?: unknown } | null;
    const list = body?.items;
    if (!Array.isArray(list) || list.length !== items.length) {
      throw new Error("fallback validator: reply item count mismatch");
    }
    return items.map((item, i) => {
      const entry = list[i] as { durability?: unknown; category?: unknown } | null;
      const durability = entry?.durability;
      if (typeof durability !== "number" || !Number.isFinite(durability) || durability < 0 || durability > 1) {
        throw new Error(`fallback validator: item ${i} durability outside [0,1]`);
      }
      const category =
        entry && typeof entry.category === "string" && CATEGORIES.includes(entry.category as Category)
          ? (entry.category as Category)
          : item.category;
      return { keep: durability >= DURABILITY_MIN, category, probability: durability };
    });
  };
}
