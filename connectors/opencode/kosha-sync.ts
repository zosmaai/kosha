import type { Plugin, PluginInput } from "@opencode-ai/plugin";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ENGINE = join(homedir(), ".config", "kosha", "sync.mjs");
const EXPORT_DIR = join(homedir(), ".local", "state", "kosha", "opencode-export");

interface MessageLike {
  info: { role: string };
  parts: { type: string; text?: string }[];
}

/** Last user text + last assistant text of a session — capture parity with
 *  pi's {prompt, reply}. Null when either side is missing or empty. */
function lastTurn(messages: MessageLike[]): { prompt: string; reply: string } | null {
  let prompt = "";
  let reply = "";
  for (const m of messages) {
    const text = m.parts
      .filter((p) => p.type === "text" && p.text?.trim())
      .map((p) => p.text!.trim())
      .join("\n");
    if (!text) continue;
    // no-text assistant turn keeps the previous reply (pairs it with the new prompt) — theoretical: idle fires once per turn.
    if (m.info.role === "user") prompt = text;
    else if (m.info.role === "assistant") reply = text;
  }
  return prompt && reply ? { prompt, reply } : null;
}

/** Detached live capture — mirrors pi's captureDetached (connectors/pi/kosha.ts).
 *  Same node-not-execPath rule as ship above, same EPIPE guard, same fail-open. */
async function liveCapture(client: PluginInput["client"], sessionID: string): Promise<void> {
  try {
    const res = await client.session.messages({ path: { id: sessionID } });
    const turn = lastTurn((res.data ?? []) as MessageLike[]);
    if (!turn) return;
    const child = spawn("node", [ENGINE, "capture", "--stdin"], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.on("error", () => {});
    // A detached child that exits early (missing config, KOSHA_SYNC_DISABLE,
    // payload > pipe buffer) must not crash opencode.
    child.stdin!.on("error", () => {});
    child.stdin!.end(
      JSON.stringify({ ...turn, provenance: { machine: "opencode", session_id: sessionID } }),
    );
    child.unref();
  } catch {
    // fail-open: capture failures are invisible
  }
}

async function materializeAndShip(client: PluginInput["client"], sessionID: string) {
  const res = await client.session.messages({ path: { id: sessionID } });
  const lines: string[] = [];
  for (const { info, parts } of res.data ?? []) {
    for (const p of parts) {
      if (p.type !== "text") continue;
      const text = p.text.trim();
      if (!text) continue;
      lines.push(JSON.stringify({ role: info.role, text, ts: info.time?.created ?? 0 }));
    }
  }
  if (lines.length === 0) return;
  mkdirSync(EXPORT_DIR, { recursive: true });
  // Stable name + stored ts → byte-identical re-exports → manifest idempotence.
  const file = join(EXPORT_DIR, `${sessionID}.jsonl`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  // Not process.execPath: opencode runs plugins in a compiled bun where execPath
  // is the opencode binary itself. The engine is Node ESM; node must be on PATH.
  const child = spawn("node", [ENGINE, "ship", "--harness", "opencode", "--file", file], {
    detached: true,
    stdio: "ignore",
  });
  child.on("error", () => {}); // node missing / spawn failure must never break opencode
  child.unref();
}

export const KoshaSync: Plugin = async (ctx) => ({
  event: async ({ event }) => {
    try {
      const e = event as { type: string; properties?: { sessionID?: string; status?: { type?: string } } };
      // session.status(idle) is the single ship trigger. The SDK event union
      // also carries session.idle, but handling both ships twice per idle.
      if (e.type === "session.status" && e.properties?.status?.type === "idle" && e.properties.sessionID) {
        const sessionID = e.properties.sessionID;
        // Live capture fires first and never awaits: ship stays the blocking path.
        // Double capture of one turn is harmless — remember()'s judge dedups.
        void liveCapture(ctx.client, sessionID);
        await materializeAndShip(ctx.client, sessionID);
      }
    } catch {
      // fail-open: sync errors never break opencode
    }
  },
});