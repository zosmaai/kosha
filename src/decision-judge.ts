/**
 * Touchpoint B — duplicate/supersede judge on the decision model. One call
 * per remember(): an action-authoritative choice plus obsolete (score) and
 * durability (noul) per candidate. On failure the judge inserts blindly —
 * the one place the fail-open policy is deliberate (spec §B).
 */
import { decisionTarget, decide, type DecisionQuestion } from "./decision";
import { DURABILITY_CRITERIA, parseVerdict, type Judge, type JudgeInput, type Verdict } from "./llm";

export const DURABILITY_DUPLICATE_MIN = 0.5;
export const CONFIDENCE_DUPLICATE_MIN = 0.5;

const DECISION_INSTRUCTIONS = `A new memory is being considered against existing memories of the same entity.
Choose exactly one action:
none = the new memory is different knowledge; store it
dup = the new memory says the same thing as an existing one; do not store it
sup = the new memory corrects, replaces or makes an existing one obsolete; store it and retire the old ones`;

interface ChoiceAnswer {
  choice: string;
  confidence: number;
}
interface ScoreAnswer {
  score: number;
}
interface NoulAnswer {
  noul: number;
}

export function createDecisionJudge(cfg: Parameters<typeof decisionTarget>[0], fetchImpl: typeof fetch = fetch): Judge {
  const { endpoint, timeoutMs } = decisionTarget(cfg);
  return async (input: JudgeInput): Promise<Verdict> => {
    if (input.candidates.length === 0) return { action: "insert" };
    const candidateIds = input.candidates.map((c) => c.id);
    const questions: DecisionQuestion[] = [
      {
        id: "decision",
        type: "choice",
        instructions: DECISION_INSTRUCTIONS,
        criteria: { none: null, dup: null, sup: null },
      },
    ];
    input.candidates.forEach((candidate, i) => {
      questions.push(
        {
          id: `s_${i}`,
          type: "score",
          instructions: `How obsolete is this existing memory, given the new one?\n\n${candidate.content}`,
          criteria: ["still fresh", "partially outdated", "fully outdated"],
        },
        {
          id: `durable_${i}`,
          type: "noul",
          instructions: `Is the new memory durable?\n\n${DURABILITY_CRITERIA}\n\nNew memory: ${input.content}`,
        },
      );
    });
    const state = [
      `new: ${input.content}`,
      "candidates:",
      ...input.candidates.map((c) => `- [${c.category}] ${c.content} (${c.id})`),
    ].join("\n");

    let answers: Record<string, unknown>;
    try {
      answers = await decide(endpoint, timeoutMs, state, questions, fetchImpl);
    } catch {
      return { action: "insert" };
    }

    const decision = answers.decision as ChoiceAnswer;
    const obsolete = (answers.s_0 as ScoreAnswer).score;
    const durability = (answers.durable_0 as NoulAnswer).noul;
    // Action-authoritative precedence: empty obsolete forces insert; sup is
    // gated on obsolete and durability; insert ignores the rest.
    const wantsDuplicate =
      obsolete > 0 &&
      (decision.choice === "dup" || (decision.choice === "sup" && durability >= DURABILITY_DUPLICATE_MIN)) &&
      decision.confidence >= CONFIDENCE_DUPLICATE_MIN;
    return parseVerdict(
      wantsDuplicate ? { action: "duplicate", id: input.candidates[0].id } : { action: "insert" },
      candidateIds,
    );
  };
}
