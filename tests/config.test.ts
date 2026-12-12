import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, loadDsn } from "../src/config.js";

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
  it("reads the pi-company-brain namespace from settings.json", () => {
    const cwd = project({ "pi-company-brain": base });
    const cfg = loadConfig(cwd, { BRAIN_GLOBAL_SETTINGS: globalSettings({}) });
    expect(cfg.dsn).toBe("postgres://global/db");
    expect(cfg.agentNames).toEqual(["pm-agent"]);
  });

  it("lets project settings override global settings key by key", () => {
    const cwd = project({ "pi-company-brain": { ...base, self: "project-self" } });
    const cfg = loadConfig(cwd, { BRAIN_GLOBAL_SETTINGS: globalSettings({}) });
    expect(cfg.self).toBe("project-self");
    expect(cfg.llmModel).toBe("global-llm");
  });

  it("lets env vars override settings files", () => {
    const cwd = project({ "pi-company-brain": base });
    const cfg = loadConfig(cwd, {
      BRAIN_GLOBAL_SETTINGS: globalSettings({}),
      BRAIN_SELF: "env-self",
      BRAIN_EMBEDDING_DIM: "768",
      BRAIN_AGENT_NAMES: "pm-agent,research-agent",
    });
    expect(cfg.self).toBe("env-self");
    expect(cfg.embeddingDim).toBe(768);
    expect(cfg.agentNames).toEqual(["pm-agent", "research-agent"]);
  });

  it("throws naming every missing required key", () => {
    const cwd = project({ "pi-company-brain": { dsn: "postgres://x/db" } });
    expect(() => loadConfig(cwd, { BRAIN_GLOBAL_SETTINGS: globalSettings({}) })).toThrow(
      /endpoint.*llmModel.*embeddingModel.*embeddingDim.*self/s,
    );
  });

  it("rejects a non-positive embeddingDim", () => {
    const cwd = project({ "pi-company-brain": { ...base, embeddingDim: 0 } });
    expect(() => loadConfig(cwd, { BRAIN_GLOBAL_SETTINGS: globalSettings({}) })).toThrow(
      /embeddingDim/,
    );
  });
});

describe("loadDsn", () => {
  it("prefers BRAIN_DSN env over settings", () => {
    const cwd = project({ "pi-company-brain": base });
    expect(
      loadDsn(cwd, { BRAIN_GLOBAL_SETTINGS: globalSettings({}), BRAIN_DSN: "postgres://env/db" }),
    ).toBe("postgres://env/db");
  });

  it("falls back to the settings namespace", () => {
    const cwd = project({ "pi-company-brain": base });
    expect(loadDsn(cwd, { BRAIN_GLOBAL_SETTINGS: globalSettings({}) })).toBe("postgres://global/db");
  });

  it("throws when no dsn is configured", () => {
    const cwd = project({ "pi-company-brain": {} });
    expect(() => loadDsn(cwd, { BRAIN_GLOBAL_SETTINGS: globalSettings({}) })).toThrow(/dsn/);
  });
});
