import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// Bundled engine ships inside the npm package; the installer copy at
// ~/.config/kosha/sync.mjs is the fallback for repo-installed setups.
const PKG_ENGINE = join(dirname(fileURLToPath(import.meta.url)), "..", "sync.mjs");
const ENGINE = existsSync(PKG_ENGINE) ? PKG_ENGINE : join(homedir(), ".config", "kosha", "sync.mjs");

/** Run the sync engine; resolve "" on any failure (fail-open everywhere). */
function runEngine(args: string[], stdin?: string): Promise<string> {
  return new Promise((resolve) => {
    try {
      const child = spawn(process.execPath, [ENGINE, ...args], {
        stdio: stdin === undefined ? ["ignore", "pipe", "ignore"] : ["pipe", "pipe", "ignore"],
      });
      let out = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 6000);
      // stdio tuple types stdout/stdin as nullable — the "pipe" positions above
      // guarantee they exist, hence the non-null assertions.
      child.stdout!.on("data", (chunk: Buffer) => { out += chunk.toString(); });
      child.on("close", () => { clearTimeout(timer); resolve(out); });
      child.on("error", () => { clearTimeout(timer); resolve(""); });
      // The child may exit before reading stdin (missing config, KOSHA_SYNC_DISABLE);
      // without this listener the resulting EPIPE would crash the harness.
      if (stdin !== undefined) {
        child.stdin!.on("error", () => {});
        child.stdin!.end(stdin);
      }
    } catch {
      resolve("");
    }
  });
}

function captureDetached(payload: { prompt: string; reply: string; provenance: Record<string, unknown> }): void {
  try {
    const child = spawn(process.execPath, [ENGINE, "capture", "--stdin"], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.on("error", () => {});
    // Same EPIPE guard as runEngine: a detached capture child that exits early
    // (missing config, KOSHA_SYNC_DISABLE, payload > pipe buffer) must not kill pi.
    child.stdin!.on("error", () => {});
    child.stdin!.end(JSON.stringify(payload));
    child.unref();
  } catch {
    // fail-open: capture failures are invisible
  }
}

function textOf(message: { role: string; content: unknown }): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter((block): block is { type: "text"; text: string } =>
      !!block && typeof block === "object" && (block as { type?: string }).type === "text")
    .map((block) => block.text)
    .join("\n");
}

export default function koshaExtension(pi: ExtensionAPI): void {
  // Last-turn tracking for capture: prompt arrives at before_agent_start, the
  // final assistant text at message_end; agent_settled consumes both. (Not
  // agent_end: it re-fires per retry and its messages lack the user message on
  // retried runs.)
  let lastPrompt = "";
  let lastReply = "";

  // ── Existing session shipping — copy unchanged (sweep only). ──
  pi.on("session_shutdown", () => {
    try {
      const child = spawn(process.execPath, [ENGINE, "sweep"], { detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
    } catch {
      // fail-open
    }
  });

  // ── Live memory: inject once per session. Injected-ness comes from the
  //    session history, not module state: /resume, reload and fork load the
  //    log, so the injected custom message is already there. ──
  pi.on("before_agent_start", async (event, ctx) => {
    // Custom-message runs arrive without a prompt; keep lastPrompt a string so
    // agent_settled's trim() never sees undefined.
    lastPrompt = typeof event.prompt === "string" ? event.prompt : "";
    lastReply = "";
    const query = lastPrompt.trim();
    if (!query) return;
    const injected = ctx.sessionManager.getBranch().some(
      (entry) => entry.type === "custom_message" && entry.customType === "kosha-memory",
    );
    if (injected) return;
    try {
      const block = (await runEngine(["recall", "--query", query])).trim();
      if (!block) return; // fail-open + nothing recalled: retry on the next prompt
      return { message: { customType: "kosha-memory", content: block, display: true } };
    } catch {
      return;
    }
  });

  pi.on("message_end", (event) => {
    const message = event.message as { role: string; content: unknown } | undefined;
    if (message?.role === "assistant") lastReply = textOf(message);
  });

  pi.on("agent_settled", (_event, ctx) => {
    const prompt = lastPrompt.trim();
    const reply = lastReply.trim();
    if (!prompt || !reply) return;
    captureDetached({
      prompt,
      reply,
      provenance: { machine: "pi", session_id: ctx.sessionManager.getSessionId() },
    });
    lastPrompt = "";
  });

  // ── Native tools ──
  pi.registerTool({
    name: "kosha_directory",
    label: "Kosha directory",
    description:
      "List people and agents in the company memory directory (name, kind, bio, memory count). Use it to find whose memory to recall from.",
    parameters: Type.Object({
      query: Type.Optional(Type.String({ description: "Filter by name or bio" })),
    }),
    promptSnippet: "List the kosha company directory",
    async execute(_id, params) {
      const args = ["directory"];
      if (params.query) args.push("--query", params.query);
      const out = (await runEngine(args)).trim();
      // AgentToolResult requires details.
      return { content: [{ type: "text", text: out || "directory empty" }], details: {} };
    },
  });

  pi.registerTool({
    name: "kosha_introduce",
    label: "Kosha introduce",
    description: "Set your kosha directory bio — who you are and what you work on.",
    parameters: Type.Object({
      bio: Type.String({ description: "One to three sentences describing you and your work" }),
    }),
    promptSnippet: "Set your kosha directory bio",
    async execute(_id, params) {
      const out = (await runEngine(["introduce", "--bio", params.bio])).trim();
      return { content: [{ type: "text", text: out || "profile updated" }], details: {} };
    },
  });

  // ── /introduce command ──
  pi.registerCommand("introduce", {
    description: "Set your kosha directory bio (who you are, what you work on)",
    async handler(_args, ctx) {
      const role = await ctx.ui.input("What do you do?", "role, team");
      if (!role) return;
      const work = await ctx.ui.input("What do you work on?", "projects, systems, current focus");
      const bio = [role, work].filter(Boolean).join(" — ").trim();
      if (!bio) return;
      const out = (await runEngine(["introduce", "--bio", bio])).trim();
      ctx.ui.notify(out || "profile updated", out ? "info" : "warning");
    },
  });
}