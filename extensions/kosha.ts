import { hostname } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadConfig, type KoshaConfig } from "../src/config";
import { createDb, type Db } from "../src/db";
import { createDecisionDeps } from "../src/decision-deps";
import { createEmbedder, type Embedder } from "../src/embed";
import { createJudge, type Judge } from "../src/llm";
import { profile } from "../src/profile";
import { recall } from "../src/recall";
import { remember } from "../src/remember";
import type { Reranker } from "../src/reranker";
import { DURABILITY_MIN, type Validator } from "../src/validator";
import { CATEGORIES, CATEGORY_DESCRIPTION, type Category } from "../src/types";

export interface KoshaDeps {
  db: Db;
  cfg: KoshaConfig;
  embed: Embedder;
  judge: Judge;
  validate?: Validator;
  rerank?: Reranker;
}

function text(body: string) {
  // AgentToolResult requires `details`; the MVP returns text only.
  return { content: [{ type: "text" as const, text: body }], details: undefined };
}

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return text(`kosha error: ${message}`);
}

interface ToolContext {
  cwd?: string;
  model?: { id?: string };
  sessionManager?: { getSessionId?: () => string };
}

export function registerKosha(
  pi: ExtensionAPI,
  makeDeps?: (cwd: string) => KoshaDeps,
): void {
  let cached: { cwd: string; deps: KoshaDeps } | undefined;

  const resolveDeps = (cwd: string): KoshaDeps => {
    if (makeDeps) return makeDeps(cwd);
    if (cached?.cwd === cwd) return cached.deps;
    const cfg = loadConfig(cwd);
    const deps: KoshaDeps = {
      db: createDb(cfg.dsn),
      cfg,
      embed: createEmbedder(cfg),
      judge: createJudge(cfg),
      ...createDecisionDeps(cfg),
    };
    cached = { cwd, deps };
    return deps;
  };

  const provenanceFor = (ctx: ToolContext) => ({
    session_id: ctx.sessionManager?.getSessionId?.() ?? null,
    machine: hostname(),
    cwd: ctx.cwd ?? process.cwd(),
    model: ctx.model?.id ?? null,
  });

  pi.registerTool({
    name: "kosha_remember",
    label: "kosha Remember",
    description:
      "Store one durable piece of knowledge in the kosha, visible to every agent and person. " +
      "Remember only what a colleague or future agent would need: durable facts, settled decisions, " +
      "corrections to how something is done, mistakes not to repeat, and procedures that were fixed. " +
      "Do NOT remember routine progress, greetings, transient debugging, or anything meaningless outside this conversation. " +
      "Kosha dedupes and supersedes automatically; corrections replace the entries they replace.",
    promptSnippet: "Store durable company knowledge",
    promptGuidelines: [
      "Call kosha_remember when you learn something durable, not for routine progress.",
      "When you correct earlier knowledge, store the correction — the old entry is superseded automatically.",
      "One memory per call, one self-contained sentence.",
    ],
    parameters: Type.Object({
      category: Type.Union(
        CATEGORIES.map((c) => Type.Literal(c)) as never,
        { description: CATEGORY_DESCRIPTION },
      ),
      content: Type.String({
        description:
          "The knowledge as one self-contained sentence, understandable without this conversation. " +
          "Example: 'Accounting closes the books on the 5th; requests after the 3rd slip to next month.'",
      }),
      entity: Type.Optional(
        Type.String({
          description:
            "Who or what the memory belongs to: a person's name or an agent name. " +
            "Defaults to the configured self entity.",
        }),
      ),
      kind: Type.Optional(
        Type.Union([Type.Literal("human"), Type.Literal("agent")], {
          description: "Entity kind when creating a new entity. Inferred from configured agent names otherwise.",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const deps = resolveDeps(ctx.cwd ?? process.cwd());
        const result = await remember(
          { ...deps, provenance: provenanceFor(ctx) },
          params as { category: Category; content: string; entity?: string; kind?: "human" | "agent" },
        );
        if (result.action === "rejected") {
          return text(
            `Not stored: durability ${result.probability.toFixed(2)} is below the ${DURABILITY_MIN} threshold. ` +
              `Phrase it as durable knowledge if it really is — e.g. "we decided X because Y" — and try again.`,
          );
        }
        if (result.action === "duplicate") {
          return text(`Already known (memory ${result.id}); nothing stored.`);
        }
        if (result.action === "superseded") {
          return text(
            `Stored memory ${result.id} and superseded ${result.superseded_ids.length} earlier entr` +
              `${result.superseded_ids.length === 1 ? "y" : "ies"}: ${result.superseded_ids.join(", ")}.`,
          );
        }
        return text(`Stored memory ${result.id}.`);
      } catch (error) {
        return errorText(error);
      }
    },
  });

  pi.registerTool({
    name: "kosha_recall",
    label: "kosha Recall",
    description:
      "Search the kosha for knowledge learned anywhere in the company: durable facts, " +
      "mistakes not to repeat, and procedures that already work. Use it before asking a person, " +
      "and before solving something that may already have been solved and corrected.",
    promptSnippet: "Recall company knowledge",
    promptGuidelines: [
      "Call kosha_recall before asking how something is done here or repeating a past mistake.",
      "Scope with entity when the knowledge belongs to a specific person or agent.",
    ],
    parameters: Type.Object({
      query: Type.String({ description: "What you want to know. Natural language, specific terms help." }),
      entity: Type.Optional(Type.String({ description: "Only memories belonging to this person or agent." })),
      category: Type.Optional(
        Type.Union(CATEGORIES.map((c) => Type.Literal(c)) as never, { description: CATEGORY_DESCRIPTION }),
      ),
      limit: Type.Optional(Type.Number({ description: "Maximum entries to return. Default 10." })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const deps = resolveDeps(ctx.cwd ?? process.cwd());
        const input = params as { query: string; entity?: string; category?: Category; limit?: number };
        const results = await recall({ db: deps.db, embed: deps.embed, rerank: deps.rerank }, input);
        if (results.length === 0) return text("No company memory matched.");
        const lines = results.map((hit) => {
          const source = (hit.provenance as { session_id?: string }).session_id;
          return `- [${hit.category}] (${hit.entity}, ${hit.created_at.slice(0, 10)}) ${hit.content}` +
            `${source ? `\n  session: ${source}` : ""}`;
        });
        return text(`${results.length} memor${results.length === 1 ? "y" : "ies"}:\n${lines.join("\n")}`);
      } catch (error) {
        return errorText(error);
      }
    },
  });

  pi.registerTool({
    name: "kosha_profile",
    label: "kosha Profile",
    description:
      "Everything the kosha knows about one person or agent, grouped by category, newest first. " +
      "Use it when taking over someone's work, or to see what an agent has accumulated.",
    promptSnippet: "Read a person's or agent's profile",
    promptGuidelines: ["Call kosha_profile before taking over work a person or another agent was doing."],
    parameters: Type.Object({
      entity: Type.String({ description: "Person or agent name." }),
      category: Type.Optional(
        Type.Union(CATEGORIES.map((c) => Type.Literal(c)) as never, { description: CATEGORY_DESCRIPTION }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const deps = resolveDeps(ctx.cwd ?? process.cwd());
        const input = params as { entity: string; category?: Category };
        const result = await profile({ db: deps.db }, input);
        if (result.entries.length === 0) return text(`No company memory for ${result.entity}.`);
        const lines: string[] = [`Profile: ${result.entity}`];
        for (const category of CATEGORIES) {
          const entries = result.entries.filter((entry) => entry.category === category);
          if (entries.length === 0) continue;
          lines.push(`\n## ${category}`);
          for (const entry of entries) lines.push(`- (${entry.created_at.slice(0, 10)}) ${entry.content}`);
        }
        if (result.truncated) lines.push(`\n(truncated at 200 entries)`);
        return text(lines.join("\n"));
      } catch (error) {
        return errorText(error);
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerKosha(pi);
}
