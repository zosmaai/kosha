import { describe, expect, it } from "vitest";
import { chunkText, parseSessionText } from "../src/session.js";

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
});
