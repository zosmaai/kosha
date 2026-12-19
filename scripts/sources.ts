import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ADAPTERS } from "../src/adapters";
import { loadConfig } from "../src/config";
import { createDb } from "../src/db";
import { normalizeName } from "../src/entities";
import { parseServiceAccount } from "../src/google";
import { getSecret, setSecret, loadSecretsKey } from "../src/secrets";
import { entityExists, findSourceByPrefix, insertSource, listSources, updateSource } from "../src/sources";

export interface CliDeps {
  db: import("../src/db").Db;
  cfg: import("../src/config").KoshaConfig;
  log: (line: string) => void;
}

interface ParsedArgs {
  positional: string[];
  opts: Record<string, string>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const opts: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (key === "enabled") {
      opts.enabled = "true";
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`--${key} needs a value`);
    opts[key] = value;
    i++;
  }
  return { positional, opts };
}

async function cmdList(deps: CliDeps): Promise<void> {
  const rows = await listSources(deps.db);
  if (rows.length === 0) {
    deps.log("no sources configured");
    return;
  }
  for (const row of rows) {
    deps.log(
      `${row.id}  ${row.adapter}/${row.entity}  enabled=${row.enabled}  secret=${row.secret ?? "-"}  last_error=${row.last_error ?? "-"}`,
    );
  }
}

async function cmdAdd(opts: Record<string, string>, deps: CliDeps): Promise<void> {
  const adapterKey = opts.adapter;
  if (!adapterKey) throw new Error("--adapter is required");
  const adapter = ADAPTERS[adapterKey];
  if (!adapter) throw new Error(`unknown adapter "${adapterKey}" (known: ${Object.keys(ADAPTERS).join(", ")})`);
  const entityRaw = opts.entity;
  if (!entityRaw) throw new Error("--entity is required");
  const entity = normalizeName(entityRaw);
  if (!(await entityExists(deps.db, entity))) {
    throw new Error(`entity "${entity}" does not exist — add the person first (npm run add-user -w web -- ...)`);
  }
  let rawConfig: unknown = {};
  if (opts.config !== undefined) {
    try {
      rawConfig = JSON.parse(opts.config);
    } catch {
      throw new Error("--config must be valid JSON");
    }
  }
  const config = adapter.parseConfig(rawConfig); // SourceConfigError propagates
  // Per-item entity overrides (spec §C2) must exist, same rule as the source
  // entity — a typo'd mailbox entity would otherwise silently drop items.
  for (const ref of adapter.entityRefs?.(config) ?? []) {
    if (!(await entityExists(deps.db, ref))) {
      throw new Error(`entity "${ref}" does not exist — add the person first`);
    }
  }
  let secret = opts.secret;
  if (secret && opts["key-file"] === undefined) {
    // Same check as the API routes: a typo'd name would otherwise report a
    // misleading "has no secret" error every worker tick.
    const stored = await getSecret(deps.db, loadSecretsKey(), secret);
    if (stored === undefined) throw new Error(`secret "${secret}" not found — store it first (store-key)`);
  }
  if (opts["key-file"] !== undefined) {
    const name = secret ?? `sources/${adapterKey}/${entity}`;
    const json = readFileSync(opts["key-file"], "utf8");
    if (adapterKey === "google") parseServiceAccount(json); // validate before storing
    await setSecret(deps.db, loadSecretsKey(), name, json);
    secret = name;
    deps.log(`stored secret "${name}"`);
  }
  const row = await insertSource(deps.db, {
    adapter: adapterKey,
    entity,
    config,
    ...(secret ? { secret } : {}),
    enabled: opts.enabled === "true",
  });
  deps.log(`added source ${row.id} (${adapterKey}/${entity})`);
}

async function cmdToggle(command: "enable" | "disable", positional: string[], deps: CliDeps): Promise<void> {
  const [idOrPrefix] = positional;
  if (!idOrPrefix) throw new Error(`usage: sources ${command} <id>`);
  const matches = await findSourceByPrefix(deps.db, idOrPrefix);
  if (matches.length === 0) throw new Error(`no source matches "${idOrPrefix}"`);
  if (matches.length > 1) throw new Error(`"${idOrPrefix}" is ambiguous (${matches.length} matches)`);
  await updateSource(deps.db, matches[0].id, { enabled: command === "enable" });
  deps.log(`${matches[0].id} ${command === "enable" ? "enabled" : "disabled"}`);
}

async function cmdStoreKey(opts: Record<string, string>, deps: CliDeps): Promise<void> {
  const name = opts.name;
  const file = opts.file;
  if (!name || !file) throw new Error("usage: sources store-key --name <name> --file <path>");
  const json = readFileSync(file, "utf8");
  try {
    JSON.parse(json);
  } catch {
    throw new Error(`secret file "${file}" is not valid JSON`);
  }
  // shortcut: name heuristic for service-account validation — store-key has
  // no adapter context; a wrong-shaped key surfaces as worker last_error.
  if (/google/i.test(name)) parseServiceAccount(json);
  await setSecret(deps.db, loadSecretsKey(), name, json);
  deps.log(`stored secret "${name}"`);
}

export async function runCli(argv: string[], deps: CliDeps): Promise<number> {
  const { positional, opts } = parseArgs(argv);
  const command = positional[0];
  try {
    switch (command) {
      case "list":
        await cmdList(deps);
        break;
      case "add":
        await cmdAdd(opts, deps);
        break;
      case "enable":
      case "disable":
        await cmdToggle(command, positional.slice(1), deps);
        break;
      case "store-key":
        await cmdStoreKey(opts, deps);
        break;
      default:
        throw new Error(`unknown command "${command ?? ""}" (expected list | add | enable | disable | store-key)`);
    }
    return 0;
  } catch (error) {
    deps.log(`sources: ${error instanceof Error ? error.message : String(error)}`);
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