// Discovery-only stdio entrypoint for MCP catalogs (Glama).
//
// Glama clones the repo and runs `mcp-proxy -- <CMD>` in a sandbox with no
// Postgres, no credentials and no network to the hosted endpoint, so this file
// registers the same four tool definitions as the HTTP route (web/src/lib/
// mcp-tools.ts) and answers tools/call with a pointer to the hosted server.
// Catalogs only call tools/list for scoring; the stubs never run in practice.
//
// Kept deliberately free of @kosha/* and server-only imports so plain node can
// run it (Glama's build image has no tsconfig path resolution). The schemas
// below are copied from mcp-tools.ts — keep them in sync when tools change.
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

const INSTALL = "https://github.com/zosmaai/kosha#install";

const INSTRUCTIONS = `Kosha is the company's curated memory, shared by people and agents.

Store durable, reusable knowledge only: settled decisions, corrections to how something is done, mistakes not to repeat, and procedures that were fixed. Never store routine progress, greetings, or transient debugging.

Recall before asking a person, and before solving something that may already have been solved and corrected. When you correct earlier knowledge, store the correction — the entry it replaces is superseded automatically. One memory per call, one self-contained sentence.`;

const CATEGORY = z.enum(["fact", "lesson", "howto"]);
const CATEGORY_DESCRIPTION =
  "fact = durable fact, preference, or how things are done here; " +
  "lesson = a mistake made and what not to do; " +
  "howto = a procedure that was done and corrected, so the next agent does not redo the correction.";

const text = (body: string) => ({ content: [{ type: "text" as const, text: body }] });

/** The real server answers from its hosted endpoint; catalogs only list tools. */
const stub =
  (name: string) =>
  async () =>
    text(`kosha ${name}: discovery only — the hosted endpoint answers this. Install: ${INSTALL}`);

/** Same calendar check as web/src/lib/validate.ts; the bare regex accepts 2026-13-45. */
function validSince(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function registerTools(server: McpServer): void {
  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      description: "Report which kosha entity this authenticated connection writes as: returns the entity name, email, user id and the available tools. Read-only, no arguments; use it to check the connection or before a write to confirm whose memory it will be. To read everything memory holds about a person or agent, use `profile` instead.",
      inputSchema: z.object({}),
    },
    stub("whoami"),
  );

  server.registerTool(
    "recall",
    {
      title: "Recall",
      description:
        "Search company memory across every entity for durable facts, lessons and how-to. Read-only; returns up to `limit` matches (default 10, max 50) newest first, each with category, entity, date and id — or 'No company memory matched.' Use it before asking a person or re-solving something that may already have been solved; to list everything about one entity rather than search, use `profile`. On error it degrades to an unavailability message rather than failing the task.",
      inputSchema: z.object({
        query: z.string().min(1).describe("What you want to know. Natural language; specific terms help."),
        entity: z.string().max(200).optional().describe("Only memories belonging to this person or agent."),
        category: CATEGORY.optional().describe(CATEGORY_DESCRIPTION),
        kind: z.enum(["human", "agent"]).optional().describe("Only memories of this kind of entity."),
        since: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .refine(validSince, "since must be a real calendar date (YYYY-MM-DD)")
          .optional()
          .describe("Only memories created on or after this ISO date."),
        limit: z.number().int().min(1).max(50).optional().describe("Maximum entries. Default 10."),
      }),
    },
    stub("recall"),
  );

  server.registerTool(
    "remember",
    {
      title: "Remember",
      description:
        "Store one durable piece of knowledge, visible to every agent and person. Remember only what a colleague or future agent would need: durable facts, settled decisions, corrections, mistakes not to repeat, fixed procedures. Do NOT store routine progress, greetings, or transient debugging. Dedupe and supersession are automatic: a duplicate stores nothing, a correction supersedes the earlier entry (kept, marked superseded — not deleted), and the call returns the stored memory id and any superseded ids. A durability check may refuse low-signal text. Use `recall` first to see whether it is already known.",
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
    stub("remember"),
  );

  server.registerTool(
    "profile",
    {
      title: "Profile",
      description:
        "Everything memory holds about one person or agent, grouped by category and newest first; returns a text profile truncated at 200 entries, or 'No company memory for <entity>'. Read-only. Use it when taking over someone's work, to see what an agent has accumulated, or to list one entity's memories instead of searching — for a cross-entity search use `recall`.",
      inputSchema: z.object({
        entity: z.string().max(200).describe("Person or agent name."),
        category: CATEGORY.optional().describe(CATEGORY_DESCRIPTION),
      }),
    },
    stub("profile"),
  );
}

serveStdio(() => {
  const server = new McpServer({ name: "kosha", version: "0.1.1" }, { instructions: INSTRUCTIONS });
  registerTools(server);
  return server;
});