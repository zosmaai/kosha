import { globSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename } from "node:path";
import { loadConfig, type KoshaConfig } from "../src/config.js";
import { createDb, type Db } from "../src/db.js";
import { createEmbedder, type Embedder } from "../src/embed.js";
import { createDistiller, createJudge, type Distiller, type Judge } from "../src/llm.js";
import { remember } from "../src/remember.js";
import { chunkText, parseSessionText } from "../src/session.js";
import type { Category } from "../src/types.js";

export interface BackfillDeps {
  db: Db;
  cfg: KoshaConfig;
  embed: Embedder;
  judge: Judge;
  distill: Distiller;
  log?: (line: string) => void;
}

export interface BackfillOptions {
  files: string[];
  entity: string;
  dryRun: boolean;
  machine: string;
}

export interface BackfillSummary {
  inserted: number;
  superseded: number;
  duplicates: number;
  failed: number;
}

export async function runBackfill(
  deps: BackfillDeps,
  options: BackfillOptions,
): Promise<BackfillSummary> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const summary: BackfillSummary = { inserted: 0, superseded: 0, duplicates: 0, failed: 0 };

  for (const file of options.files) {
    try {
      const doc = parseSessionText(readFileSync(file, "utf8"), basename(file, ".jsonl"));
      const chunks = chunkText(doc.text);
      if (chunks.length === 0) {
        log(`skip ${file}: no transcript text`);
        continue;
      }

      for (const chunk of chunks) {
        const candidates = await deps.distill(chunk);
        for (const candidate of candidates) {
          if (options.dryRun) {
            log(`[dry-run] ${candidate.category}: ${candidate.content}`);
            summary.inserted += 1;
            continue;
          }
          const result = await remember(
            {
              db: deps.db,
              cfg: deps.cfg,
              embed: deps.embed,
              judge: deps.judge,
              provenance: {
                session_id: doc.sessionId,
                machine: options.machine,
                cwd: doc.cwd,
                model: doc.model,
              },
            },
            { category: candidate.category as Category, content: candidate.content, entity: options.entity },
          );
          if (result.action === "inserted") summary.inserted += 1;
          else if (result.action === "superseded") summary.superseded += 1;
          else summary.duplicates += 1;
        }
      }
      log(`ok ${file}: ${doc.sessionId}`);
    } catch (error) {
      summary.failed += 1;
      const message = error instanceof Error ? error.message : String(error);
      log(`failed ${file}: ${message}`);
    }
  }

  return summary;
}

function parseArgs(argv: string[]) {
  const args: { sessions?: string; entity?: string; dryRun: boolean } = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--sessions") args.sessions = argv[++i];
    else if (arg === "--entity") args.entity = argv[++i];
    else if (arg === "--dry-run") args.dryRun = true;
  }
  if (!args.sessions) throw new Error("--sessions <glob> is required");
  if (!args.entity) throw new Error("--entity <name> is required");
  return args as { sessions: string; entity: string; dryRun: boolean };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  try {
    const files = globSync(args.sessions).map((file) => String(file)).sort();
    console.log(`backfilling ${files.length} session file(s) for entity ${args.entity}`);
    const summary = await runBackfill(
      {
        db,
        cfg,
        embed: createEmbedder(cfg),
        judge: createJudge(cfg),
        distill: createDistiller(cfg),
      },
      { files, entity: args.entity, dryRun: args.dryRun, machine: hostname() },
    );
    console.log(
      `done: ${summary.inserted} inserted, ${summary.superseded} superseded, ` +
        `${summary.duplicates} duplicate, ${summary.failed} failed`,
    );
  } finally {
    await db.close();
  }
}

const isMain = process.argv[1]?.endsWith("backfill.ts") || process.argv[1]?.endsWith("backfill.js");
if (isMain) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
