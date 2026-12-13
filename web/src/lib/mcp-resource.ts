export const MCP_PATH = "api/mcp";

/** Only the MCP endpoint advertises protected-resource metadata. */
export function isMcpResourcePath(segments: string[]): boolean {
  return segments.join("/") === MCP_PATH;
}