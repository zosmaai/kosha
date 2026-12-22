import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ENTRY = join(fileURLToPath(new URL(".", import.meta.url)), "..", "web", "src", "lib", "stdio-entry.ts");

/** Speaks newline-delimited JSON-RPC to the entry over stdio, the way Glama's mcp-proxy does. */
function client() {
  const child = spawn(process.execPath, [ENTRY], { stdio: ["pipe", "pipe", "pipe"] });
  let buffer = "";
  const waiters: { id: number; resolve: (msg: Record<string, unknown>) => void }[] = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const msg = JSON.parse(line) as { id?: number };
      const waiter = waiters.find((w) => w.id === msg.id);
      if (waiter) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(msg as Record<string, unknown>);
      }
    }
  });
  const send = (method: string, params: Record<string, unknown>, id?: number): Promise<Record<string, unknown> | undefined> => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params, ...(id ? { id } : {}) }) + "\n");
    if (id === undefined) return Promise.resolve(undefined);
    return new Promise<Record<string, unknown>>((resolve) => waiters.push({ id, resolve }));
  };
  const call = async (method: string, params: Record<string, unknown>, id: number) => (await send(method, params, id))!;
  return { send, call, close: () => child.stdin.end() };
}

describe("stdio discovery entry", () => {
  it("lists the four kosha tools and answers a call with the hosted-endpoint pointer", async () => {
    const c = client();
    const init = await c.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "glama", version: "0" } }, 1);
    expect((init.result as { serverInfo: { name: string } }).serverInfo.name).toBe("kosha");
    await c.send("notifications/initialized", {});

    const listed = await c.call("tools/list", {}, 2);
    const tools = (listed.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(tools.sort()).toEqual(["profile", "recall", "remember", "whoami"]);

    const called = await c.call("tools/call", { name: "remember", arguments: { category: "fact", content: "x" } }, 3);
    const text = ((called.result as { content: { text: string }[] }).content[0] ?? { text: "" }).text;
    expect(text).toContain("discovery only");
    c.close();
  });
});