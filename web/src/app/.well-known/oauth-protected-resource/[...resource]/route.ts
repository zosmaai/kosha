import { auth, mcpResource } from "@/lib/auth";

type RouteContext = { params: Promise<{ resource: string[] }> };

/** Derived, so the advertised path and the guarded path cannot drift apart. */
const mcpPath = () => new URL(mcpResource).pathname.replace(/^\/+/, "");

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const { resource } = await context.params;
  if (resource.join("/") !== mcpPath()) return new Response(null, { status: 404 });
  return auth.handler(request);
}
