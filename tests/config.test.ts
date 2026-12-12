import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, loadDsn } from "../src/config";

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
      /endpoint.*llmModel.*embeddingModel.*embeddingDim/s,
    );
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

describe("loadDsn", () => {
  it("prefers KOSHA_DSN env over settings", () => {
    const cwd = project({ "kosha": base });
    expect(
      loadDsn(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}), KOSHA_DSN: "postgres://env/db" }),
    ).toBe("postgres://env/db");
  });

  it("falls back to the settings namespace", () => {
    const cwd = project({ "kosha": base });
    expect(loadDsn(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}) })).toBe("postgres://global/db");
  });

  it("throws when no dsn is configured", () => {
    const cwd = project({ "kosha": {} });
    expect(() => loadDsn(cwd, { KOSHA_GLOBAL_SETTINGS: globalSettings({}) })).toThrow(/dsn/);
  });
});
