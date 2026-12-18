import { CATEGORIES, type Category } from "./types";

export type Verdict =
  | { action: "insert" }
  | { action: "duplicate"; id: string }
  | { action: "supersede"; ids: string[] };

export interface JudgeInput {
  content: string;
  category: Category;
  candidates: { id: string; content: string; category: string }[];
}

export type Judge = (input: JudgeInput) => Promise<Verdict>;
export type Distiller = (text: string) => Promise<{ category: Category; content: string }[]>;

export interface LlmConfig {
  endpoint: string;
  llmModel: string;
}

/**
 * Untrusted model reply → verdict. Ids that are not among the prefetched
 * candidates are discarded, so an invented id can never retire a memory.
 * When a duplicate verdict carries no id, the most similar candidate wins
 * (candidates arrive ordered by cosine similarity).
 */
export function parseVerdict(raw: unknown, candidateIds: string[]): Verdict {
  if (candidateIds.length === 0) return { action: "insert" };
  if (!raw || typeof raw !== "object") return { action: "insert" };
  const obj = raw as Record<string, unknown>;
  const action = typeof obj.action === "string" ? obj.action.trim().toLowerCase() : "";

  if (action === "duplicate") {
    const id = typeof obj.id === "string" ? obj.id : candidateIds[0];
    return candidateIds.includes(id) ? { action: "duplicate", id } : { action: "insert" };
  }
  if (action === "supersede") {
    const rawIds = Array.isArray(obj.ids) ? obj.ids : [];
    const ids = rawIds.filter((value): value is string => typeof value === "string" && candidateIds.includes(value));
    return ids.length > 0 ? { action: "supersede", ids: [...new Set(ids)] } : { action: "insert" };
  }
  return { action: "insert" };
}

export function parseCandidates(raw: unknown): { category: Category; content: string }[] {
  if (!raw || typeof raw !== "object") return [];
  const list = (raw as Record<string, unknown>).memories;
  if (!Array.isArray(list)) return [];
  const out: { category: Category; content: string }[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const { category, content } = item as Record<string, unknown>;
    if (typeof content !== "string" || typeof category !== "string") continue;
    const text = content.trim();
    if (!text) continue;
    if (!CATEGORIES.includes(category as Category)) continue;
    out.push({ category: category as Category, content: text });
  }
  return out;
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

export async function chatJson(cfg: LlmConfig, system: string, user: string, fetchImpl: typeof fetch): Promise<unknown> {
  if (!cfg.endpoint || !cfg.llmModel) {
    throw new Error("kosha: distillation needs KOSHA_ENDPOINT and KOSHA_LLM_MODEL");
  }
  const url = `${cfg.endpoint.replace(/\/+$/, "")}/chat/completions`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: cfg.llmModel,
      temperature: 0,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!response.ok) throw new Error(`llm request failed: ${response.status}`);
  const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("llm response contained no message content");
  return extractJson(content);
}

const JUDGE_SYSTEM = `You maintain a curated company memory. Decide how a new memory relates to existing ones.
Reply with JSON only: {"action":"insert"} | {"action":"duplicate","id":"<id>"} | {"action":"supersede","ids":["<id>",...]}
- duplicate: the new memory says the same thing as an existing one. Pick the closest.
- supersede: the new memory corrects, replaces or makes an existing one obsolete. List every such id.
- insert: the new memory is different knowledge.
Use only ids from the candidates. Never invent an id.`;

export function createJudge(cfg: LlmConfig, fetchImpl: typeof fetch = fetch): Judge {
  return async (input) => {
    const candidateIds = input.candidates.map((c) => c.id);
    const user = [
      `New memory [${input.category}]: ${input.content}`,
      "",
      "Existing memories:",
      ...input.candidates.map((c) => `- id=${c.id} [${c.category}] ${c.content}`),
    ].join("\n");
    return parseVerdict(await chatJson(cfg, JUDGE_SYSTEM, user, fetchImpl), candidateIds);
  };
}

/** Durability wording shared by the distiller and the decision-layer validator. */
export const DURABILITY_CRITERIA = `Save only knowledge a future colleague or agent would need: durable facts, settled decisions, corrections ("we used to do X, now Y"), mistakes not to repeat, and procedures that were done and corrected.
Do NOT save routine progress, greetings, transient debugging, or anything only meaningful inside one conversation.`;

const DISTILL_SYSTEM = `You distil work sessions into durable company memory.
${DURABILITY_CRITERIA}
Each memory is one self-contained sentence, understandable without the session.
Reply with JSON only: {"memories":[{"category":"fact","content":"..."}]}
category is one of: fact (durable fact or preference), lesson (a mistake and what not to do), howto (a procedure that works). Return {"memories":[]} when the session holds nothing durable.`;

export function createDistiller(cfg: LlmConfig, fetchImpl: typeof fetch = fetch): Distiller {
  return async (text) => parseCandidates(await chatJson(cfg, DISTILL_SYSTEM, text, fetchImpl));
}
