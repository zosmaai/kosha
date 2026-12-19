import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { runtimeDeps } from "@/lib/kosha";
import { parseRemember } from "@/lib/validate";
import { remember } from "@kosha/remember";

export async function POST(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const body = parseRemember((await request.json()) as Record<string, unknown>);
    const result = await remember(
      { ...(await runtimeDeps()), provenance: { ...body.provenance, by: caller.entity } },
      { category: body.category, content: body.content, entity: body.entity ?? caller.entity, kind: body.kind },
    );
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}