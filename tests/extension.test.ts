import { describe, expect, it } from "vitest";
import { registerCompanyBrain, type BrainDeps } from "../extensions/company-brain.js";
import { FakeDb } from "./fakes.js";
import type { BrainConfig } from "../src/config.js";

const cfg: BrainConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  self: "arjun",
  agentNames: ["pm-agent"],
};

function fakePi() {
  const tools: { name: string; description: string; execute: (...args: unknown[]) => Promise<unknown> }[] = [];
  const pi = {
    registerTool: (tool: unknown) => tools.push(tool as never),
  } as never;
  return { pi, tools };
}

const ctx = {
  cwd: "/tmp/work",
  model: { id: "claude" },
  sessionManager: { getSessionId: () => "sess-1" },
};

describe("registerCompanyBrain", () => {
  it("registers the three tools", () => {
    const { pi, tools } = fakePi();
    const deps: BrainDeps = {
      db: new FakeDb(),
      cfg,
      embed: async () => [0.1, 0.2, 0.3],
      judge: async () => ({ action: "insert" }),
    };
    registerCompanyBrain(pi, () => deps);
    expect(tools.map((t) => t.name)).toEqual(["brain_remember", "brain_recall", "brain_profile"]);
  });

  it("brain_remember writes and reports the action", async () => {
    const { pi, tools } = fakePi();
    const db = new FakeDb((sql) => {
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m1" }];
      return [];
    });
    registerCompanyBrain(pi, () => ({
      db,
      cfg,
      embed: async () => [0.1, 0.2, 0.3],
      judge: async () => ({ action: "insert" }),
    }));
    const tool = tools.find((t) => t.name === "brain_remember")!;
    const result = (await tool.execute("call-1", { category: "fact", content: "  " }, undefined, undefined, ctx)) as {
      content: { text: string }[];
    };
    expect(result.content[0].text).toMatch(/empty/i);
  });

  it("brain_profile returns the profile text", async () => {
    const { pi, tools } = fakePi();
    const db = new FakeDb(() => [
      {
        id: "m1",
        category: "howto",
        content: "Run hk.pkl before pushing",
        created_at: "2026-12-12T00:00:00Z",
        provenance: { session_id: "s1" },
      },
    ]);
    registerCompanyBrain(pi, () => ({ db, cfg, embed: async () => [0, 0, 0], judge: async () => ({ action: "insert" }) }));
    const tool = tools.find((t) => t.name === "brain_profile")!;
    const result = (await tool.execute("call-2", { entity: "arjun" }, undefined, undefined, ctx)) as {
      content: { text: string }[];
    };
    expect(result.content[0].text).toContain("Run hk.pkl before pushing");
    expect(result.content[0].text).toContain("howto");
  });

  it("surfaces database errors as text instead of throwing", async () => {
    const { pi, tools } = fakePi();
    const db = new FakeDb(() => {
      throw new Error("connect ECONNREFUSED");
    });
    registerCompanyBrain(pi, () => ({ db, cfg, embed: async () => [0, 0, 0], judge: async () => ({ action: "insert" }) }));
    const tool = tools.find((t) => t.name === "brain_recall")!;
    const result = (await tool.execute("call-3", { query: "x" }, undefined, undefined, ctx)) as {
      content: { text: string }[];
    };
    expect(result.content[0].text).toMatch(/ECONNREFUSED/);
  });
});
