import { describe, expect, it } from "vitest";
import { chunkText, parseClaudeText, parseOpencodeText, parseSessionText } from "../src/session";

const lines = [
  JSON.stringify({ type: "session", version: 3, id: "sess-1", timestamp: "2026-12-01T10:00:00Z", cwd: "/home/arjun/work" }),
  JSON.stringify({ type: "model_change", id: "a", parentId: null, provider: "anthropic", modelId: "claude-x" }),
  JSON.stringify({ type: "message", id: "b", parentId: "a", timestamp: "t", message: { role: "user", content: [{ type: "text", text: "How do we push?" }] } }),
  JSON.stringify({ type: "message", id: "c", parentId: "b", timestamp: "t", message: { role: "assistant", content: [{ type: "text", text: "Run hk.pkl check." }, { type: "tool_use", name: "bash" }] } }),
  JSON.stringify({ type: "message", id: "d", parentId: "c", timestamp: "t", message: { role: "toolResult", content: [{ type: "text", text: "ignored" }] } }),
  "not json at all",
  "",
].join("\n");

describe("parseSessionText", () => {
  it("extracts id, cwd, model and user/assistant text only", () => {
    const doc = parseSessionText(lines, "fallback");
    expect(doc.sessionId).toBe("sess-1");
    expect(doc.cwd).toBe("/home/arjun/work");
    expect(doc.model).toBe("claude-x");
    expect(doc.text).toContain("user: How do we push?");
    expect(doc.text).toContain("assistant: Run hk.pkl check.");
    expect(doc.text).not.toContain("ignored");
  });

  it("falls back to the given id when the header is missing", () => {
    const doc = parseSessionText('{"type":"message","message":{"role":"user","content":"hi"}}', "file-name");
    expect(doc.sessionId).toBe("file-name");
    expect(doc.text).toBe("user: hi");
  });
});

describe("chunkText", () => {
  it("splits on paragraph boundaries under the cap", () => {
    const text = "a".repeat(10) + "\n\n" + "b".repeat(10);
    expect(chunkText(text, 15)).toEqual(["aaaaaaaaaa", "bbbbbbbbbb"]);
  });

  it("returns nothing for empty text", () => {
    expect(chunkText("   ", 100)).toEqual([]);
  });

  it("hard-splits a single oversized paragraph", () => {
    expect(chunkText("x".repeat(25), 10)).toEqual(["xxxxxxxxxx", "xxxxxxxxxx", "xxxxx"]);
  });

  it("does not emit an empty chunk at the size boundary", () => {
    expect(chunkText("a".repeat(15), 15)).toEqual(["a".repeat(15)]);
    expect(chunkText("b".repeat(14), 15)).toEqual(["b".repeat(14)]);
  });
});

describe("parseClaudeText", () => {
  const claudeSession = [
    JSON.stringify({ type: "user", message: { role: "user", content: "how do we close books?" } }),
    JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "On the 5th." },
          { type: "tool_use", id: "t1", name: "Bash", input: {} },
        ],
      },
    }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } }),
    JSON.stringify({ type: "summary", summary: "compacted", leafUuid: "x" }),
  ].join("\n");

  it("keeps text blocks, skips tool_use/tool_result/summary", () => {
    const doc = parseClaudeText(claudeSession, "fallback-id");
    expect(doc.sessionId).toBe("fallback-id");
    expect(doc.text).toBe("user: how do we close books?\n\nassistant: On the 5th.");
  });

  it("skips invalid lines", () => {
    const doc = parseClaudeText("not json\n" + claudeSession, "fallback-id");
    expect(doc.text).toBe("user: how do we close books?\n\nassistant: On the 5th.");
  });

  it("skips isMeta and sidechain entries", () => {
    const raw = [
      JSON.stringify({ type: "user", message: { role: "user", content: "real question" } }),
      JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: "<command-name>/init</command-name>" } }),
      JSON.stringify({ type: "assistant", isSidechain: true, message: { role: "assistant", content: "sidechain thought" } }),
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: "real answer" } }),
    ].join("\n");
    const doc = parseClaudeText(raw, "fallback-id");
    expect(doc.text).toBe("user: real question\n\nassistant: real answer");
  });
});

describe("parseOpencodeText", () => {
  const opencodeSession = [
    JSON.stringify({ role: "user", text: "how do we close books?", ts: 1 }),
    JSON.stringify({ role: "assistant", text: "On the 5th.", ts: 2 }),
    JSON.stringify({ role: "assistant", text: "  ", ts: 3 }),
    "broken line",
  ].join("\n");

  it("maps role/text lines and skips blanks and invalid lines", () => {
    const doc = parseOpencodeText(opencodeSession, "sess-oc");
    expect(doc.sessionId).toBe("sess-oc");
    expect(doc.text).toBe("user: how do we close books?\n\nassistant: On the 5th.");
  });
});
