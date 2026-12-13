import { auth } from "@/lib/auth";
import { isMcpResourcePath } from "@/lib/mcp-resource";

type RouteContext = { params: Promise<{ resource: string[] }> };

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const { resource } = await context.params;
  if (!isMcpResourcePath(resource)) return new Response(null, { status: 404 });
  return auth.handler(request);
}