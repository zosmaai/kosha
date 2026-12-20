import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../src/config";
import { createDb, type Db } from "../src/db";
import { createEmbedder } from "../src/embed";
import { importJsonl } from "../src/export-import";

interface CliDeps {
  db: Db;
  cfg: ReturnType<typeof loadConfig>;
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
    const file = opts.file;
    if (!file) throw new Error("--file is required");
    const lines = readFileSync(file, "utf8").split("\n");
    const report = await importJsonl(
      { db: deps.db, embed: createEmbedder(deps.cfg), agentNames: deps.cfg.agentNames },
      lines,
    );
    deps.log(`imported=${report.inserted} duplicates=${report.duplicates}`);
    return 0;
  } catch (error) {
    deps.log(`import: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  try {
    process.exitCode = await runCli(process.argv.slice(2), { db, cfg, log: (line) => console.log(line) });
  } finally {
    await db.close();
  }
}