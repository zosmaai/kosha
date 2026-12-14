import { globSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { loadConfig } from "../src/config";
import { createDb } from "../src/db";

/**
 * Mark session files as already processed without re-running them — for batches
 * backfilled before tracking existed. Counts stay 0 (unknown); the hash is the proof.
 * Usage: npm run backfill:seed -- --sessions '<glob>' --entity <name>
 */
function parseArgs(argv: string[]) {
  const args: { sessions?: string; entity?: string } = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--sessions") args.sessions = argv[++i];
    else if (argv[i] === "--entity") args.entity = argv[++i];
  }
  if (!args.sessions) throw new Error("--sessions <glob> is required");
  if (!args.entity) throw new Error("--entity <name> is required");
  return args as { sessions: string; entity: string };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  try {
    const files = globSync(args.sessions).map((file) => String(file)).sort();
    const entities = await db.query<{ id: string }>("SELECT id FROM entities WHERE name = $1", [args.entity]);
    const entityId = entities[0]?.id;
    if (!entityId) throw new Error(`entity ${args.entity} not found`);
    let seeded = 0;
    for (const file of files) {
      const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
      const rows = await db.query(
        `INSERT INTO backfilled_files (entity_id, sha256, path) VALUES ($1, $2, $3)
         ON CONFLICT (entity_id, sha256) DO NOTHING RETURNING id`,
        [entityId, sha, basename(file)],
      );
      if (rows.length > 0) seeded += 1;
    }
    console.log(`seeded ${seeded} of ${files.length} file(s) for entity ${args.entity} (rest already tracked)`);
  } finally {
    await db.close();
  }
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
