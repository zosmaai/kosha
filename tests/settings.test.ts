import { describe, expect, it } from "vitest";
import { DEFAULT_RECALL_FUSION_WEIGHTS, DEFAULT_RECALL_MIN_SCORE, type KoshaConfig } from "../src/config";
import { deleteSetting, getSettings, mergeRuntimeConfig, setSettings } from "../src/settings";
import { FakeDb } from "./fakes";

const cfg: KoshaConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  self: "arjun",
  agentNames: [],
  allowedDomains: [],
  recallMinScore: DEFAULT_RECALL_MIN_SCORE,
  recallFusionWeights: [...DEFAULT_RECALL_FUSION_WEIGHTS],
};

describe("getSettings", () => {
  it("maps known rows to typed overrides; unknown and stale rows are skipped", async () => {
    const db = new FakeDb(() => [
      { key: "recall.minScore", value: 3 },
      { key: "recall.fusionWeights", value: [2, 1] },
      { key: "recall.rerank", value: false },
      { key: "judge.endpoint", value: "http://decide/v1" },
      { key: "unknown.key", value: 1 },
      { key: "recall.minScore", value: 99 }, // stale row: dropped, not fatal
    ]);
    expect(await getSettings(db)).toEqual({
      recallMinScore: 3,
      recallFusionWeights: [2, 1],
      recallRerank: false,
      decisionEndpoint: "http://decide/v1",
    });
  });

  it("returns {} when the table is empty", async () => {
    expect(await getSettings(new FakeDb(() => []))).toEqual({});
  });

  it("maps the accessControl.enabled row to accessControl; non-boolean rows are dropped", async () => {
    const db = new FakeDb(() => [
      { key: "accessControl.enabled", value: true },
      { key: "accessControl.enabled", value: "yes" }, // second row same key: stale, dropped
    ]);
    // getSettings keeps the LAST parsed value per key; the "yes" row throws in
    // parseRowValue and is skipped, leaving the true row's value.
    expect((await getSettings(db)).accessControl).toBe(true);
  });
});

describe("setSettings / deleteSetting", () => {
  it("upserts each key under its row name", async () => {
    const db = new FakeDb();
    await setSettings(db, { recallMinScore: 1, decisionEndpoint: "" });
    expect(db.calls).toHaveLength(2);
    expect(db.calls[0].sql).toContain("ON CONFLICT (key)");
    expect(db.calls[0].params).toEqual(["recall.minScore", JSON.stringify(1)]);
    expect(db.calls[1].params).toEqual(["judge.endpoint", JSON.stringify("")]);
  });

  it("deletes by row name", async () => {
    const db = new FakeDb();
    await deleteSetting(db, "recallRerank");
    expect(db.calls[0].sql).toContain("DELETE FROM settings");
    expect(db.calls[0].params).toEqual(["recall.rerank"]);
  });
});

describe("mergeRuntimeConfig", () => {
  it("DB overrides win; unset keys keep file/env values", () => {
    const merged = mergeRuntimeConfig(cfg, { recallMinScore: 4, recallRerank: true });
    expect(merged.recallMinScore).toBe(4);
    expect(merged.recallRerank).toBe(true);
    expect(merged.recallFusionWeights).toEqual(cfg.recallFusionWeights);
    expect(merged.dsn).toBe(cfg.dsn);
  });

  it('"" endpoint disables the decision layer (config.ts rule)', () => {
    const withEndpoint = { ...cfg, decisionEndpoint: "http://decide" };
    expect(mergeRuntimeConfig(withEndpoint, { decisionEndpoint: "" }).decisionEndpoint).toBeUndefined();
    expect(mergeRuntimeConfig(withEndpoint, { decisionEndpoint: "http://other" }).decisionEndpoint).toBe("http://other");
    expect(mergeRuntimeConfig(withEndpoint, {}).decisionEndpoint).toBe("http://decide");
  });
});
