import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { getPool } from "@/lib/pool";
import { koshaDeps } from "@/lib/kosha";
import { entityKind, listEntities, setBio } from "@/lib/directory";
import { getUser } from "@/lib/session";
import { parseBio, str, BadInput } from "@/lib/validate";
import { normalizeName } from "@kosha/entities";

export async function GET(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
    return json({ entities: await listEntities(getPool(), q) });
  } catch (error) {
    return errorResponse(error);
  }
}

// Admin path: set any entity's bio. Upsert (not UPDATE) so a user with no
// entities row can still get a bio — same guarantee as the self route.
export async function PATCH(request: Request) {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const bio = parseBio(body); // guards non-object bodies (400, not TypeError)
    const entity = normalizeName(str(body.entity, "entity", 200));
    if (!entity) throw new BadInput("entity is required");
    await setBio(getPool(), entity, bio, entityKind(entity, koshaDeps().cfg.agentNames));
    return json({ entity, bio });
  } catch (error) {
    return errorResponse(error);
  }
}