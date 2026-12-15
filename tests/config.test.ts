import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

function project(settings: unknown): string {
  const cwd = mkdtempSync(join(tmpdir(), "brain-cfg-"));
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify(settings));
  return cwd;
}

function globalSettings(settings: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "brain-global-"));
  const file = join(dir, "settings.json");
  writeFileSync(file, JSON.stringify(settings));
  return file;
}

const base = {
  dsn: "postgres://global/db",
  endpoint: "http://global:8001/v1",
  llmModel: "global-llm",
  embeddingModel: "global-embed",
  embeddingDim: 1024,
  self: "global-self",
  agentNames: ["pm-agent"],
};

describe("loadConfig", () => {
  it("reads the kosha namespace from settings.json", () => {
    const cwd = project({ "kosha": base });
    const cfg = loadConfig(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}) });
    expect(cfg.dsn).toBe("postgres://global/db");
    expect(cfg.agentNames).toEqual(["pm-agent"]);
  });

  it("lets project settings override global settings key by key", () => {
    const cwd = project({ "kosha": { ...base, self: "project-self" } });
    const cfg = loadConfig(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}) });
    expect(cfg.self).toBe("project-self");
    expect(cfg.llmModel).toBe("global-llm");
  });

  it("lets env vars override settings files", () => {
    const cwd = project({ "kosha": base });
    const cfg = loadConfig(cwd, {
      KOSHA_GLOBAL_SETTINGS: globalSettings({}),
      KOSHA_SELF: "env-self",
      KOSHA_EMBEDDING_DIM: "768",
      KOSHA_AGENT_NAMES: "pm-agent,research-agent",
    });
    expect(cfg.self).toBe("env-self");
    expect(cfg.embeddingDim).toBe(768);
    expect(cfg.agentNames).toEqual(["pm-agent", "research-agent"]);
  });

  it("throws naming every missing required key", () => {
    const cwd = project({ "kosha": { dsn: "postgres://x/db" } });
    expect(() => loadConfig(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}) })).toThrow(
      /embeddingDim/s,
    );
  });

  it("boots without llm config — validated where used", () => {
    const cwd = project({ "kosha": { dsn: "postgres://x/db", embeddingDim: 768 } });
    const cfg = loadConfig(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}) });
    expect(cfg.endpoint).toBeUndefined();
  });

  it("does not require self", () => {
    const cwd = project({ kosha: { ...base, self: undefined } });
    expect(loadConfig(cwd, {}).self).toBeUndefined();
  });

  it("reads allowedDomains from the environment", () => {
    const cfg = loadConfig(project({ kosha: base }), { KOSHA_ALLOWED_DOMAINS: "zosma.ai, acme.dev" });
    expect(cfg.allowedDomains).toEqual(["zosma.ai", "acme.dev"]);
  });

  it("rejects a non-positive embeddingDim", () => {
    const cwd = project({ "kosha": { ...base, embeddingDim: 0 } });
    expect(() => loadConfig(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}) })).toThrow(
      /embeddingDim/,
    );
  });
});

describe("decision layer config", () => {
  it("defaults the timeout to 3000 and leaves the endpoint unset", () => {
    const cwd = project({ "kosha": base });
    const cfg = loadConfig(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}) });
    expect(cfg.decisionEndpoint).toBeUndefined();
    expect(cfg.decisionTimeoutMs).toBe(3000);
  });

  it("reads decision keys from settings and lets env override them", () => {
    const cwd = project({ "kosha": { ...base, decisionEndpoint: "http://d:5040/v1", decisionTimeoutMs: 1500 } });
    const fromSettings = loadConfig(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}) });
    expect(fromSettings.decisionEndpoint).toBe("http://d:5040/v1");
    expect(fromSettings.decisionTimeoutMs).toBe(1500);
    const fromEnv = loadConfig(cwd, {
      KOSHA_GLOBAL_SETTINGS: globalSettings({}),
      KOSHA_DECISION_ENDPOINT: "http://e:6060",
      KOSHA_DECISION_TIMEOUT_MS: "900",
    });
    expect(fromEnv.decisionEndpoint).toBe("http://e:6060");
    expect(fromEnv.decisionTimeoutMs).toBe(900);
  });

  it("disables the layer when the endpoint is empty in env or settings", () => {
    const cwd = project({ "kosha": { ...base, decisionEndpoint: "http://d:5040" } });
    expect(
      loadConfig(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}), KOSHA_DECISION_ENDPOINT: "" }).decisionEndpoint,
    ).toBeUndefined();
    const empty = project({ "kosha": { ...base, decisionEndpoint: "" } });
    expect(loadConfig(empty, { KOSHA_GLOBAL_SETTINGS: globalSettings({}) }).decisionEndpoint).toBeUndefined();
  });

  it("falls back to the default timeout when it is invalid or non-positive", () => {
    const cwd = project({ "kosha": { ...base, decisionTimeoutMs: 0 } });
    expect(loadConfig(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}) }).decisionTimeoutMs).toBe(3000);
    const invalid = loadConfig(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}), KOSHA_DECISION_TIMEOUT_MS: "abc" });
    expect(invalid.decisionTimeoutMs).toBe(3000);
  });
});
