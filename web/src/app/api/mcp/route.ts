import { requireMcpAuth } from "@better-auth/mcp";
import {
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { auth, mcpResource } from "@/lib/auth";
import { buildServer } from "@/lib/mcp-tools";

const allowedHostnames = () => {
  const configured = [process.env.BETTER_AUTH_URL, process.env.MCP_RESOURCE_URL]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .map((value) => new URL(value).hostname);
  return [...new Set([...localhostAllowedHostnames(), ...configured])];
};

const mcpHandler = createMcpHandler(() => buildServer());

const protectedHandler = requireMcpAuth(
  auth,
  async (request, claims) => {
    const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const scope = typeof claims.scope === "string" ? claims.scope : "";
    return mcpHandler.fetch(request, {
      authInfo: {
        token,
        clientId: typeof claims.aud === "string" ? claims.aud : "",
        scopes: scope.length > 0 ? scope.split(" ") : [],
        expiresAt: claims.exp,
        extra: claims,
      },
    });
  },
  { resource: mcpResource },
);

export async function POST(request: Request): Promise<Response> {
  const hosts = allowedHostnames();
  const rejected =
    hostHeaderValidationResponse(request, hosts) ??
    originValidationResponse(request, [...localhostAllowedOrigins(), ...hosts]);
  if (rejected) return rejected;
  return protectedHandler(request);
}