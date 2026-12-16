import { existsSync, globSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { basename } from "node:path";
import { loadConfig, type KoshaConfig } from "../src/config";
import { createDb, type Db } from "../src/db";
import { createDecisionDeps } from "../src/decision-deps";
import { createEmbedder, type Embedder } from "../src/embed";
import { createDistiller, createJudge, type Distiller, type Judge } from "../src/llm";
import { remember } from "../src/remember";
import { chunkText, parseClaudeText, parseOpencodeText, parseSessionText } from "../src/session";
import type { Category } from "../src/types";
import type { Validator } from "../src/validator";

/** One validate() call per this many candidates (spec §B batch cap). */
const VALIDATE_BATCH = 10;

/** Known transcript parsers; --format is validated against these. */
const FORMATS = ["pi", "claude", "opencode"] as const;

/** Staging layout is <entity>/<harness>/... when an upload packs several harnesses; the label segment picks the parser. */
export function inferFormat(file: string, entity: string): "pi" | "claude" | "opencode" {
  const parts = file.split("/");
  const i = parts.lastIndexOf(entity);
  const label = i >= 0 ? parts[i + 1] : "";
  return label === "claude" || label === "opencode" ? label : "pi";
}

export interface BackfillDeps {
  db: Db;
  cfg: KoshaConfig;
  embed: Embedder;
  judge: Judge;
  distill: Distiller;
  validate?: Validator;
  log?: (line: string) => void;
}

export interface BackfillOptions {
  files: string[];
  entity: string;
  dryRun: boolean;
  machine: string;
  /** Transcript format; default "pi". Routed by the nightly sweep from the staging <harness>/ dir name. */
  format?: "pi" | "claude" | "opencode";
  /** Unlink files recorded as processed (or already-processed skips) after the run. Failed files stay for retry. */
  cleanup?: boolean;
}

export interface BackfillSummary {
  inserted: number;
  superseded: number;
  duplicates: number;
  rejected: number;
  failed: number;
  skipped: number;
}

export async function runBackfill(
  deps: BackfillDeps,
  options: BackfillOptions,
): Promise<BackfillSummary> {
  const log = deps.log ?? ((line: string) => console.log(line));
  if (options.format !== undefined && !FORMATS.includes(options.format)) {
    throw new Error(`unknown --format "${options.format}" (expected ${FORMATS.join("|")})`);
  }
  const summary: BackfillSummary = { inserted: 0, superseded: 0, duplicates: 0, rejected: 0, failed: 0, skipped: 0 };

  const resolveEntityId = async (): Promise<string | null> => {
    const rows = await deps.db.query<{ id: string }>("SELECT id FROM entities WHERE name = $1", [options.entity]);
    return rows[0]?.id ?? null;
  };
  let entityId = await resolveEntityId();

  // Record what a file yielded; tracking is best-effort and never fails the run.
  // Returns whether the tracking insert actually landed: cleanup only unlinks
  // files whose tracking succeeded, so a failed insert keeps them for retry.
  const record = async (
    file: string,
    sha: string,
    sessionId: string | null,
    before: BackfillSummary,
    failed: boolean,
  ): Promise<boolean> => {
    if (options.dryRun) return false;
    if (!entityId) entityId = await resolveEntityId();
    if (!entityId) return false;
    try {
      await deps.db.query(
        `INSERT INTO backfilled_files (entity_id, sha256, path, session_id, inserted, superseded, duplicate, rejected, failed)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (entity_id, sha256) DO UPDATE SET
           path = EXCLUDED.path, session_id = EXCLUDED.session_id,
           inserted = EXCLUDED.inserted, superseded = EXCLUDED.superseded,
           duplicate = EXCLUDED.duplicate, rejected = EXCLUDED.rejected,
           failed = EXCLUDED.failed, processed_at = now()`,
        [
          entityId,
          sha,
          basename(file),
          sessionId,
          summary.inserted - before.inserted,
          summary.superseded - before.superseded,
          summary.duplicates - before.duplicates,
          summary.rejected - before.rejected,
          failed,
        ],
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`tracking failed for ${file}: ${message}`);
      return false;
    }
    return true;
  };

  for (const file of options.files) {
    const before = { ...summary };
    let sha = "";
    try {
      const content = readFileSync(file, "utf8");
      sha = createHash("sha256").update(content).digest("hex");
      if (entityId && !options.dryRun) {
        const seen = await deps.db.query(
          "SELECT 1 FROM backfilled_files WHERE entity_id = $1 AND sha256 = $2 AND NOT failed",
          [entityId, sha],
        );
        if (seen.length > 0) {
          summary.skipped += 1;
          log(`skip ${file}: already processed`);
          if (options.cleanup && !options.dryRun) rmSync(file, { force: true });
          continue;
        }
      }
      const format = options.format ?? inferFormat(file, options.entity);
      const parse =
        format === "claude" ? parseClaudeText : format === "opencode" ? parseOpencodeText : parseSessionText;
      const doc = parse(content, basename(file, ".jsonl"));
      const chunks = chunkText(doc.text);
      if (chunks.length === 0) {
        log(`skip ${file}: no transcript text`);
        const tracked = await record(file, sha, doc.sessionId, before, false);
        if (options.cleanup && !options.dryRun && tracked) rmSync(file, { force: true });
        continue;
      }

      let chunkFailed = false;
      for (const chunk of chunks) {
        const candidates = await deps.distill(chunk);
        let validated: { keep: boolean; category: Category; probability: number }[] | undefined;
        if (deps.validate && candidates.length > 0) {
          try {
            for (let i = 0; i < candidates.length; i += VALIDATE_BATCH) {
              const batch = candidates.slice(i, i + VALIDATE_BATCH);
              const results = await deps.validate(
                batch.map((candidate) => ({ category: candidate.category, content: candidate.content })),
              );
              validated = (validated ?? []).concat(results);
            }
          } catch (error) {
            summary.failed += 1;
            chunkFailed = true;
            const message = error instanceof Error ? error.message : String(error);
            log(`failed ${file}: validate ${message}`);
            continue;
          }
        }
        for (const [index, candidate] of candidates.entries()) {
          const verdict = validated?.[index];
          if (verdict && !verdict.keep) {
            summary.rejected += 1;
            log(`[validate] rejected (${verdict.probability.toFixed(2)}): ${candidate.content}`);
            continue;
          }
          const category = (verdict?.category ?? candidate.category) as Category;
          if (options.dryRun) {
            log(`[dry-run] ${category}: ${candidate.content}`);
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
                // The chunk was validated above (spec §A); remember() honours
                // the caller's stamp instead of overwriting it.
                validation: deps.validate ? "run" : "skipped",
              },
            },
            { category, content: candidate.content, entity: options.entity },
          );
          if (result.action === "inserted") summary.inserted += 1;
          else if (result.action === "superseded") summary.superseded += 1;
          else if (result.action === "duplicate") summary.duplicates += 1;
          else summary.rejected += 1;
        }
      }
      if (!chunkFailed) log(`ok ${file}: ${doc.sessionId}`);
      const tracked = await record(file, sha, doc.sessionId, before, chunkFailed);
      if (options.cleanup && !options.dryRun && tracked && !chunkFailed) rmSync(file, { force: true });
    } catch (error) {
      summary.failed += 1;
      const message = error instanceof Error ? error.message : String(error);
      log(`failed ${file}: ${message}`);
      if (sha) await record(file, sha, null, before, true);
    }
  }

  return summary;
}

function parseArgs(argv: string[]) {
  const args: { sessions?: string; entity?: string; dryRun: boolean; format?: string; cleanup?: boolean } = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--sessions") args.sessions = argv[++i];
    else if (arg === "--entity") args.entity = argv[++i];
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--format") args.format = argv[++i];
    else if (arg === "--cleanup") args.cleanup = true;
  }
  if (!args.sessions) throw new Error("--sessions <glob> is required");
  if (!args.entity) throw new Error("--entity <name> is required");
  return args as { sessions: string; entity: string; dryRun: boolean; format?: string; cleanup?: boolean };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  try {
    const files = globSync(args.sessions).map((file) => String(file)).sort();
    console.log(`backfilling ${files.length} session file(s) for entity ${args.entity}`);
    const decision = createDecisionDeps(cfg);
    const summary = await runBackfill(
      {
        db,
        cfg,
        embed: createEmbedder(cfg),
        // Decision judge when the layer is configured; the chat judge stays
        // as the unset fallback (spec §B).
        judge: decision.judge ?? createJudge(cfg),
        distill: createDistiller(cfg),
        validate: decision.validate,
      },
      {
        files,
        entity: args.entity,
        dryRun: args.dryRun,
        machine: hostname(),
        format: args.format as BackfillOptions["format"] | undefined,
        cleanup: args.cleanup,
      },
    );
    console.log(
      `done: ${summary.inserted} inserted, ${summary.superseded} superseded, ` +
        `${summary.duplicates} duplicate, ${summary.rejected} rejected, ${summary.failed} failed, ` +
        `${summary.skipped} skipped`,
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
