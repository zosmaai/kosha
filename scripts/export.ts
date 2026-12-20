import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../src/config";
import { createDb, type Db } from "../src/db";
import { exportEntity, formatJsonl, formatMarkdown } from "../src/export-import";

interface CliDeps {
  db: Db;
  log: (line: string) => void;
}

function parseArgs(argv: string[]): Record<string, string> {
  const opts: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`--${key} needs a value`);
    opts[key] = value;
    i++;
  }
  return opts;
}

export async function runCli(argv: string[], deps: CliDeps): Promise<number> {
  try {
    const opts = parseArgs(argv);
    const entity = opts.entity;
    if (!entity) throw new Error("--entity is required");
    const format = opts.format ?? "jsonl";
    if (format !== "jsonl" && format !== "markdown") throw new Error("--format must be jsonl or markdown");
    const rows = await exportEntity(deps.db, entity);
    const out = format === "jsonl" ? formatJsonl(rows) : formatMarkdown(rows);
    if (opts.out) {
      writeFileSync(opts.out, out);
      deps.log(`exported ${rows.length} memories (${entity}, ${format}) -> ${opts.out}`);
    } else {
      process.stdout.write(out);
    }
    return 0;
  } catch (error) {
    deps.log(`export: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  try {
    process.exitCode = await runCli(process.argv.slice(2), { db, log: (line) => console.log(line) });
  } finally {
    await db.close();
  }
}