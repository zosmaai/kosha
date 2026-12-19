import { McpServer } from "@modelcontextprotocol/server";
import { profile } from "@kosha/profile";
import { recall } from "@kosha/recall";
import { remember } from "@kosha/remember";
import { CATEGORIES, type Category } from "@kosha/types";
import { z } from "zod";
import { koshaDeps, runtimeDeps } from "./kosha";
import { callerFromClaims, rememberTarget } from "./mcp-claims";
import { failure, formatProfile, formatRemember, safeRecall } from "./mcp-format";
import { parseRemember, validSince } from "./validate";

const INSTRUCTIONS = `Kosha is the company's curated memory, shared by people and agents.

Store durable, reusable knowledge only: settled decisions, corrections to how something is done, mistakes not to repeat, and procedures that were fixed. Never store routine progress, greetings, or transient debugging.

Recall before asking a person, and before solving something that may already have been solved and corrected. When you correct earlier knowledge, store the correction — the entry it replaces is superseded automatically. One memory per call, one self-contained sentence.`;

const CATEGORY = z.enum([...CATEGORIES] as [Category, ...Category[]]);
const CATEGORY_DESCRIPTION =
  "fact = durable fact, preference, or how things are done here; " +
  "lesson = a mistake made and what not to do; " +
  "howto = a procedure that was done and corrected, so the next agent does not redo the correction.";

const text = (body: string) => ({ content: [{ type: "text" as const, text: body }] });
const failed = (body: string) => ({ content: [{ type: "text" as const, text: body }], isError: true });

type ToolContext = { http?: { authInfo?: { extra?: unknown } } };

/** Verified claims, or a throw. Never read identity from a tool argument. */
const callerOf = (ctx: unknown) => callerFromClaims((ctx as ToolContext | undefined)?.http?.authInfo?.extra);

function registerTools(server: McpServer): void {
  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      description: "Which kosha entity this connection writes as. Use it to check the connection.",
      inputSchema: z.object({}),
    },
    async (_args, ctx) => {
      try {
        const caller = callerOf(ctx);
        return text(
          `entity: ${caller.entity}\nemail: ${caller.email ?? "(none)"}\nuser: ${caller.userId}\ntools: whoami, recall, remember, profile`,
        );
      } catch (error) {
        return failed(failure("whoami", error));
      }
    },
  );

  server.registerTool(
    "recall",
    {
      title: "Recall",
      description:
        "Search company memory for knowledge learned anywhere: durable facts, mistakes not to repeat, and procedures that already work. Use it before asking a person and before solving something that may already be solved.",
      inputSchema: z.object({
        query: z.string().min(1).describe("What you want to know. Natural language; specific terms help."),
        entity: z.string().max(200).optional().describe("Only memories belonging to this person or agent."),
        category: CATEGORY.optional().describe(CATEGORY_DESCRIPTION),
        kind: z.enum(["human", "agent"]).optional().describe("Only memories of this kind of entity."),
        // Same validator as the REST route: the bare regex alone accepts 2026-13-45.
        since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(validSince, "since must be a real calendar date (YYYY-MM-DD)").optional().describe("Only memories created on or after this ISO date."),
        limit: z.number().int().min(1).max(50).optional().describe("Maximum entries. Default 10."),
      }),
    },
    async (args, ctx) => {
      try {
        callerOf(ctx); // auth only: recall spans the whole kosha, the caller is not a filter.
        // Config and DB failures are recall failures too: degrade, never fail the task.
        return text(
          await safeRecall(async () => {
            const { db, embed, rerank, recallMinScore, recallWeights } = await runtimeDeps();
            return recall({ db, embed, rerank, minScore: recallMinScore, weights: recallWeights }, args);
          }),
        );
      } catch (error) {
        return failed(failure("recall", error));
      }
    },
  );

  server.registerTool(
    "remember",
    {
      title: "Remember",
      description:
        "Store one durable piece of knowledge, visible to every agent and person. Remember only what a colleague or future agent would need: durable facts, settled decisions, corrections, mistakes not to repeat, fixed procedures. Do NOT store routine progress, greetings, or transient debugging. Dedupe and supersession are automatic.",
      inputSchema: z.object({
        category: CATEGORY.describe(CATEGORY_DESCRIPTION),
        content: z
          .string()
          .min(1)
          .max(4000)
          .describe(
            "One self-contained sentence, understandable without this conversation. " +
              "Example: 'Accounting closes the books on the 5th; requests after the 3rd slip to next month.'",
          ),
        entity: z
          .string()
          .max(200)
          .optional()
          .describe("Who the memory is about. Defaults to you (the authenticated entity)."),
        kind: z
          .enum(["human", "agent"])
          .optional()
          .describe("Entity kind when creating a new entity. Inferred from configured agent names otherwise."),
        provenance: z
          .object({
            session_id: z.string().max(500).nullable().optional(),
            machine: z.string().max(500).optional(),
            cwd: z.string().max(500).optional(),
            model: z.string().max(500).nullable().optional(),
          })
          .optional()
          .describe("Where the memory came from. Optional; `by` is always set from your identity."),
      }),
    },
    async (args, ctx) => {
      try {
        const caller = callerOf(ctx);
        const input = parseRemember({
          category: args.category,
          content: args.content,
          entity: args.entity,
          kind: args.kind,
          // parseRemember defaults `machine` to "web"; these calls come from an agent.
          provenance: { ...args.provenance, machine: args.provenance?.machine ?? "mcp" },
        });
        const target = rememberTarget(caller, input.entity);
        const deps = await runtimeDeps();
        const result = await remember(
          { ...deps, provenance: { ...input.provenance, by: target.provenanceBy } },
          { category: input.category, content: input.content, entity: target.entity, kind: input.kind },
        );
        return text(formatRemember(result));
      } catch (error) {
        return failed(failure("remember", error));
      }
    },
  );

  server.registerTool(
    "profile",
    {
      title: "Profile",
      description:
        "Everything memory holds about one person or agent, grouped by category, newest first. Use it when taking over someone's work or to see what an agent has accumulated.",
      inputSchema: z.object({
        entity: z.string().max(200).describe("Person or agent name."),
        category: CATEGORY.optional().describe(CATEGORY_DESCRIPTION),
      }),
    },
    async (args, ctx) => {
      try {
        callerOf(ctx);
        const { db } = koshaDeps();
        return text(formatProfile(await profile({ db }, args)));
      } catch (error) {
        return failed(failure("profile", error));
      }
    },
  );
}

export function buildServer(): McpServer {
  const server = new McpServer({ name: "kosha", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  registerTools(server);
  return server;
}