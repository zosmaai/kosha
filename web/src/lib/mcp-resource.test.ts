import { describe, expect, it } from "vitest";
import { isMcpResourcePath } from "./mcp-resource";

describe("isMcpResourcePath", () => {
  it("accepts the MCP endpoint", () => {
    expect(isMcpResourcePath(["api", "mcp"])).toBe(true);
  });

  it("rejects anything else", () => {
    expect(isMcpResourcePath(["api", "recall"])).toBe(false);
    expect(isMcpResourcePath([])).toBe(false);
  });
});