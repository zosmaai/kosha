import type { Plugin, PluginInput } from "@opencode-ai/plugin";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ENGINE = join(homedir(), ".config", "kosha", "sync.mjs");
const EXPORT_DIR = join(homedir(), ".local", "state", "kosha", "opencode-export");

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
        await materializeAndShip(ctx.client, e.properties.sessionID);
      }
    } catch {
      // fail-open: sync errors never break opencode
    }
  },
});