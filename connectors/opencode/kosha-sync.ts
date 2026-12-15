import type { Plugin } from "@opencode-ai/plugin";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ENGINE = join(homedir(), ".config", "kosha", "sync.mjs");
const EXPORT_DIR = join(homedir(), ".local", "state", "kosha", "opencode-export");

type MessageLike = { info: { role?: string; time?: { created?: number } }; parts: { type?: string; text?: string }[] };

async function materializeAndShip(client: { session: { messages: (a: { path: { id: string } }) => Promise<{ data: MessageLike[] }> } }, sessionID: string) {
  const res = await client.session.messages({ path: { id: sessionID } });
  const lines = (res.data ?? []).flatMap(({ info, parts }) =>
    (parts ?? [])
      .filter((p) => p.type === "text" && (p.text ?? "").trim())
      .map((p) => JSON.stringify({ role: info.role, text: (p.text ?? "").trim(), ts: info.time?.created ?? 0 })),
  );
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
      if (e.type === "session.status" && e.properties?.status?.type === "idle" && e.properties.sessionID) {
        await materializeAndShip(ctx.client as never, e.properties.sessionID);
      }
      if (e.type === "session.idle" && e.properties?.sessionID) {
        await materializeAndShip(ctx.client as never, e.properties.sessionID);
      }
    } catch {
      // fail-open: sync errors never break opencode
    }
  },
});
