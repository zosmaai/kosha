import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDsn } from "../src/config.js";
import { createDb } from "../src/db.js";

const HERE = dirname(fileURLToPath(import.meta.url));
// localhost only: the DSN and memory content must never leave this machine.
const HOST = "127.0.0.1";
const PORT = Number(process.env.BRAIN_VIEWER_PORT ?? 8791);

const db = createDb(loadDsn(process.cwd()));

const STATIC: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/viewer.js": ["viewer.js", "text/javascript; charset=utf-8"],
  "/graph.js": ["graph.js", "text/javascript; charset=utf-8"],
};

// embeddings are deliberately not selected: 768 floats per row, useless in the browser.
const GRAPH_SQL = `
  SELECT id, entity_id, category, content, status, superseded_by,
         provenance->>'session_id' AS session_id, provenance->>'machine' AS machine,
         provenance->>'cwd' AS cwd, provenance->>'model' AS model, created_at
  FROM memories ORDER BY created_at`;

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = (req.url ?? "/").split("?")[0];
  if (url === "/api/graph") {
    const [entities, memories] = await Promise.all([
      db.query<{ id: string; kind: string; name: string }>(
        "SELECT id, kind, name FROM entities ORDER BY name",
      ),
      db.query(GRAPH_SQL),
    ]);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ entities, memories, generated_at: new Date().toISOString() }));
    return;
  }
  const file = STATIC[url];
  if (!file) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": file[1] });
  res.end(await readFile(join(HERE, file[0])));
}

createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: String(error) }));
  });
}).listen(PORT, HOST, () => {
  console.log(`company brain viewer on http://${HOST}:${PORT}`);
});
