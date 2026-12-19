/**
 * A1 audit walker — runs the real recall path against the configured corpus
 * and prints top-k hits per query as JSON lines.
 *
 * PRIVACY: output contains real corpus content. Write it only to /tmp (or a
 * terminal); never commit output, and never copy raw pairs into docs — only
 * aggregated/redacted findings belong in docs/recall-audit.md.
 *
 * Usage: npx tsx scripts/audit-recall.ts <queries-file> [--limit N] [--dim-check]
 * Queries file: one query per line; optional "entity|query" prefix.
 * Env: standard KOSHA_* config. Omit KOSHA_DECISION_ENDPOINT to walk the
 * production MCP path (which wires no reranker); set it to walk the full path.
 * --dim-check skips the walk: re-embed a few stored memories and print cosine
 * similarity against the stored vectors (embedding model/dim mismatch check).
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../src/config";
import { createDb } from "../src/db";
import { createEmbedder } from "../src/embed";
import { createReranker } from "../src/reranker";
import { recall } from "../src/recall";

async function main(): Promise<void> {
  const [file, ...rest] = process.argv.slice(2);
  const dimCheck = rest.includes("--dim-check");
  if (!file && !dimCheck) throw new Error("usage: audit-recall.ts <queries-file> [--limit N] [--dim-check]");
  const flag = rest.indexOf("--limit");
  const limit = flag >= 0 ? Number(rest[flag + 1]) : 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("--limit must be an integer 1-50");
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  const embed = createEmbedder(cfg);
  const rerank = cfg.decisionEndpoint ? createReranker(cfg) : undefined;
  try {
    // Probe both endpoints once before walking: recall() swallows embed/rerank
    // failures silently, and a degraded walk looks like a plausible result.
    await embed("endpoint probe");
    if (rerank) await rerank({ query: "probe", hits: [{ id: "p", text: "probe memory" }] });

    if (dimCheck) {
      const rows = await db.query<{ id: string; content: string }>(
        "SELECT id, content FROM memories WHERE status = 'active' LIMIT 5",
      );
      for (const row of rows) {
        const fresh = await embed(row.content);
        const [sim] = await db.query<{ cos: number }>(
          "SELECT 1 - (embedding <=> $1::vector) AS cos FROM memories WHERE id = $2",
          [JSON.stringify(fresh), row.id],
        );
        console.log(JSON.stringify({ id: row.id, cosine_vs_stored: sim?.cos }));
      }
      return;
    }

    const deps = {
    db,
    embed,
    rerank: cfg.recallRerank === false ? undefined : rerank,
    minScore: cfg.recallMinScore,
    weights: cfg.recallFusionWeights,
  };
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const pipe = trimmed.indexOf("|");
      const entity = pipe > 0 ? trimmed.slice(0, pipe) : undefined;
      const query = pipe > 0 ? trimmed.slice(pipe + 1) : trimmed;
      const hits = await recall(deps, { query, entity, limit });
      console.log(JSON.stringify({
        query,
        entity: entity ?? null,
        hits: hits.map((h) => ({ id: h.id, entity: h.entity, category: h.category, content: h.content })),
      }));
    }
  } finally {
    await db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) void main();