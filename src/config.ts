import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface KoshaConfig {
  dsn: string;
  endpoint: string;
  llmModel: string;
  embeddingModel: string;
  embeddingDim: number;
  self?: string;
  agentNames: string[];
  allowedDomains: string[];
  decisionEndpoint?: string;
  decisionTimeoutMs?: number;
  recallMinScore: number;
  recallFusionWeights: [number, number];
  recallRerank?: boolean;
}

export const CONFIG_KEY = "kosha";
export const DEFAULT_DECISION_TIMEOUT_MS = 10000;

/** Rerank rubric is 0-4 (src/reranker.ts); noise lives at 0-1. */
export const DEFAULT_RECALL_MIN_SCORE = 2;
export const DEFAULT_RECALL_FUSION_WEIGHTS: [number, number] = [1, 1];

const REQUIRED = [
  "dsn",
  "embeddingDim",
] as const;

/** Global settings first, then project settings — later files win. */
function settingsFiles(cwd: string, env: NodeJS.ProcessEnv): string[] {
  const global =
    env.KOSHA_GLOBAL_SETTINGS ?? join(homedir(), ".pi", "agent", "settings.json");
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

export function parseRecallMinScore(value: unknown): number {
  if (value === undefined || value === "" || value === null) return DEFAULT_RECALL_MIN_SCORE;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 4) {
    throw new Error(`kosha config: recallMinScore must be an integer 0-4, got ${JSON.stringify(value)}`);
  }
  return n;
}

export function parseRecallFusionWeights(value: unknown): [number, number] {
  if (value === undefined || value === "" || value === null) return [...DEFAULT_RECALL_FUSION_WEIGHTS];
  const parts = Array.isArray(value) ? value : String(value).split(",");
  if (parts.length !== 2) {
    throw new Error(`kosha config: recallFusionWeights must be two numbers "vector,fts", got ${JSON.stringify(value)}`);
  }
  const [vector, fts] = parts.map(Number);
  if (!Number.isFinite(vector) || !Number.isFinite(fts) || vector <= 0 || fts <= 0) {
    throw new Error(`kosha config: recallFusionWeights must be two positive numbers, got ${JSON.stringify(value)}`);
  }
  return [vector, fts];
}

function parseRecallRerank(value: unknown): boolean | undefined {
  if (value === undefined || value === "" || value === null) return undefined;
  if (value === true || value === "1") return true;
  if (value === false || value === "0") return false;
  throw new Error(`kosha config: recallRerank must be 0/1, got ${JSON.stringify(value)}`);
}

export function loadConfig(cwd: string, env: NodeJS.ProcessEnv = process.env): KoshaConfig {
  const merged: Record<string, unknown> = {};
  for (const file of settingsFiles(cwd, env)) Object.assign(merged, readNamespace(file));

  const num = (value: unknown): number | undefined => {
    if (value === undefined || value === "" || value === null) return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };
  const agentNames = env.KOSHA_AGENT_NAMES
    ? env.KOSHA_AGENT_NAMES.split(",").map((s) => s.trim()).filter(Boolean)
    : ((merged.agentNames as string[] | undefined) ?? []);
  const allowedDomains = (env.KOSHA_ALLOWED_DOMAINS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const decisionEndpointRaw = env.KOSHA_DECISION_ENDPOINT ?? merged.decisionEndpoint;
  const decisionTimeout = Number(env.KOSHA_DECISION_TIMEOUT_MS ?? merged.decisionTimeoutMs);
  const recallMinScore = parseRecallMinScore(env.KOSHA_RECALL_MIN_SCORE ?? merged.recallMinScore);
  const recallFusionWeights = parseRecallFusionWeights(env.KOSHA_RECALL_FUSION_WEIGHTS ?? merged.recallFusionWeights);
  const recallRerank = parseRecallRerank(env.KOSHA_RECALL_RERANK ?? merged.recallRerank);

  const cfg: KoshaConfig = {
    dsn: (env.KOSHA_DSN ?? merged.dsn) as string,
    endpoint: (env.KOSHA_ENDPOINT ?? merged.endpoint) as string,
    llmModel: (env.KOSHA_LLM_MODEL ?? merged.llmModel) as string,
    embeddingModel: (env.KOSHA_EMBEDDING_MODEL ?? merged.embeddingModel) as string,
    embeddingDim: num(env.KOSHA_EMBEDDING_DIM ?? merged.embeddingDim) as number,
    self: (env.KOSHA_SELF ?? merged.self) as string,
    agentNames,
    allowedDomains,
    // Opt-in: unset or "" disables the whole decision layer.
    decisionEndpoint:
      typeof decisionEndpointRaw === "string" && decisionEndpointRaw !== "" ? decisionEndpointRaw : undefined,
    decisionTimeoutMs:
      Number.isFinite(decisionTimeout) && decisionTimeout > 0 ? decisionTimeout : DEFAULT_DECISION_TIMEOUT_MS,
    recallMinScore,
    recallFusionWeights,
    recallRerank,
  };

  const missing = REQUIRED.filter((key) => {
    const value = cfg[key];
    return value === undefined || value === null || value === "";
  });
  if (missing.length > 0) {
    throw new Error(
      `kosha config missing: ${missing.join(", ")}. ` +
        `Set them under "${CONFIG_KEY}" in ~/.pi/agent/settings.json or via KOSHA_* env vars.`,
    );
  }
  // pgvector's HNSW index caps `vector` columns at 2000 dimensions.
  if (!Number.isInteger(cfg.embeddingDim) || cfg.embeddingDim < 1 || cfg.embeddingDim > 2000) {
    throw new Error("kosha config: embeddingDim must be an integer between 1 and 2000");
  }
  return cfg;
}