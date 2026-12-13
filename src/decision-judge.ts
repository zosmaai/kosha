/**
 * Touchpoint B — duplicate/supersede judge on the decision model. One call per
 * remember(): an authoritative action choice, a relationship choice that names
 * the candidates, one obsolete noul per candidate, and one durability noul on
 * the new item. On failure the judge inserts blindly — the one place the
 * fail-open policy is deliberate (spec §B).
 */
import { decisionTarget, decide, type DecisionQuestion } from "./decision";
import { DURABILITY_CRITERIA, parseVerdict, type Judge, type JudgeInput, type Verdict } from "./llm";

/** Duplicate is honoured only at this action-choice confidence (spec §B). */
export const DUPLICATE_MIN_CONFIDENCE = 0.5;
/** Obsolete gate for supersede, durability gate for duplicate (spec §B). */
export const OBSOLETE_MIN = 0.5;
export const DUPLICATE_MIN_DURABILITY = 0.5;

interface ChoiceAnswer {
  choice: string;
  confidence: number;
}
interface NoulAnswer {
  noul: number;
}

/** Build the judge for one kosha config; pass fetchImpl for tests. */
export function createDecisionJudge(
  cfg: Parameters<typeof decisionTarget>[0],
  fetchImpl: typeof fetch = fetch,
): Judge {
  const { endpoint, timeoutMs } = decisionTarget(cfg);
  return async (input: JudgeInput): Promise<Verdict> => {
    if (input.candidates.length === 0) return { action: "insert" };
    const candidateIds = input.candidates.map((c) => c.id);
    const questions: DecisionQuestion[] = [
      {
        id: "rel",
        type: "choice",
        instructions:
          "A new memory is being weighed against the existing memories listed in state (each as id: content). Pick the relationship:\n" +
          "none = the new memory is different knowledge\n" +
          "dup = the new memory says the same thing as an existing memory\n" +
          "sup = the new memory corrects, replaces or makes an existing memory obsolete",
        criteria: { none: null, dup: null, sup: null },
      },
      ...input.candidates.map((c) => ({
        id: `obsolete_${c.id}`,
        type: "noul" as const,
        instructions:
          `Is the existing memory ${c.id} ("${c.content}") obsolete, given the new memory?\n\nNew memory: ${input.content}`,
      })),
      {
        id: "durable",
        type: "noul",
        instructions: `Is the new memory durable?\n\n${DURABILITY_CRITERIA}\n\nNew memory: ${input.content}`,
      },
      {
        id: "action",
        type: "choice",
        instructions:
          "Choose the action for the new memory:\n" +
          "insert = store it as new knowledge\n" +
          "duplicate = it says the same thing as an existing memory; do not store it\n" +
          "supersede = it corrects or replaces existing memories; store it and retire them",
        criteria: { insert: null, duplicate: null, supersede: null },
      },
    ];
    const state = [
      `new: ${input.content}`,
      "existing:",
      ...input.candidates.map((c) => `${c.id} [${c.category}]: ${c.content}`),
    ].join("\n");

    let answers: Record<string, unknown>;
    try {
      answers = await decide(endpoint, timeoutMs, state, questions, fetchImpl);
    } catch {
      return { action: "insert" };
    }

    const rel = (answers.rel as ChoiceAnswer).choice;
    const action = answers.action as ChoiceAnswer;
    const durable = (answers.durable as NoulAnswer).noul;
    const obsolete = input.candidates.map((c) => (answers[`obsolete_${c.id}`] as NoulAnswer).noul);

    // The action is authoritative and every gate is all-or-nothing (spec §B):
    // an unmet gate degrades to insert, never to a different verdict.
    let raw: { action: string; id?: string; ids?: string[] } = { action: "insert" };
    if (
      action.choice === "duplicate" &&
      rel === "dup" &&
      durable >= DUPLICATE_MIN_DURABILITY &&
      action.confidence >= DUPLICATE_MIN_CONFIDENCE
    ) {
      // The duplicate target is the candidate the model judges most obsolete
      // (ties keep candidate order, which is similarity order). obsolete is
      // not a gate here — the spec applies it to supersede only.
      let target = 0;
      obsolete.forEach((score, i) => {
        if (score > obsolete[target]) target = i;
      });
      raw = { action: "duplicate", id: candidateIds[target] };
    } else if (action.choice === "supersede" && rel !== "none") {
      raw = {
        action: "supersede",
        ids: input.candidates.filter((_, i) => obsolete[i] >= OBSOLETE_MIN).map((c) => c.id),
      };
    }
    return parseVerdict(raw, candidateIds);
  };
}