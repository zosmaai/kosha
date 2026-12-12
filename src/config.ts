import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface BrainConfig {
  dsn: string;
  endpoint: string;
  llmModel: string;
  embeddingModel: string;
  embeddingDim: number;
  self: string;
  agentNames: string[];
}

export const CONFIG_KEY = "pi-company-brain";

const REQUIRED = [
  "dsn",
  "endpoint",
  "llmModel",
  "embeddingModel",
  "embeddingDim",
  "self",
] as const;

/** Global settings first, then project settings — later files win. */
function settingsFiles(cwd: string, env: NodeJS.ProcessEnv): string[] {
  const global =
    env.BRAIN_GLOBAL_SETTINGS ?? join(homedir(), ".pi", "agent", "settings.json");
  return [global, join(cwd, ".pi", "settings.json")];
}

function readNamespace(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const section = parsed[CONFIG_KEY];
    return section && typeof section === "object" ? (section as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function loadConfig(cwd: string, env: NodeJS.ProcessEnv = process.env): BrainConfig {
  const merged: Record<string, unknown> = {};
  for (const file of settingsFiles(cwd, env)) Object.assign(merged, readNamespace(file));

  const num = (value: unknown): number | undefined => {
    if (value === undefined || value === "" || value === null) return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };
  const agentNames = env.BRAIN_AGENT_NAMES
    ? env.BRAIN_AGENT_NAMES.split(",").map((s) => s.trim()).filter(Boolean)
    : ((merged.agentNames as string[] | undefined) ?? []);

  const cfg: BrainConfig = {
    dsn: (env.BRAIN_DSN ?? merged.dsn) as string,
    endpoint: (env.BRAIN_ENDPOINT ?? merged.endpoint) as string,
    llmModel: (env.BRAIN_LLM_MODEL ?? merged.llmModel) as string,
    embeddingModel: (env.BRAIN_EMBEDDING_MODEL ?? merged.embeddingModel) as string,
    embeddingDim: num(env.BRAIN_EMBEDDING_DIM ?? merged.embeddingDim) as number,
    self: (env.BRAIN_SELF ?? merged.self) as string,
    agentNames,
  };

  const missing = REQUIRED.filter((key) => {
    const value = cfg[key];
    return value === undefined || value === null || value === "";
  });
  if (missing.length > 0) {
    throw new Error(
      `pi-company-brain config missing: ${missing.join(", ")}. ` +
        `Set them under "${CONFIG_KEY}" in ~/.pi/agent/settings.json or via BRAIN_* env vars.`,
    );
  }
  // pgvector's HNSW index caps `vector` columns at 2000 dimensions.
  if (!Number.isInteger(cfg.embeddingDim) || cfg.embeddingDim < 1 || cfg.embeddingDim > 2000) {
    throw new Error("pi-company-brain config: embeddingDim must be an integer between 1 and 2000");
  }
  return cfg;
}

/** DSN only — for tools that need the database but no LLM config (e.g. the viewer server). */
export function loadDsn(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const merged: Record<string, unknown> = {};
  for (const file of settingsFiles(cwd, env)) Object.assign(merged, readNamespace(file));
  const dsn = (env.BRAIN_DSN ?? merged.dsn) as string | undefined;
  if (!dsn) {
    throw new Error(
      `pi-company-brain config missing: dsn. Set BRAIN_DSN or "dsn" under "${CONFIG_KEY}" in settings.`,
    );
  }
  return dsn;
}
