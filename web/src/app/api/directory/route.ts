import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { getPool } from "@/lib/pool";
import { koshaDeps } from "@/lib/kosha";
import { entityKind, listEntities, setBio, setVisibility, VISIBILITIES, type Visibility } from "@/lib/directory";
import { strictIsAdmin } from "@kosha/access";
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

// Admin path: set any entity's bio or visibility. Upsert (not UPDATE) so a
// user with no entities row can still get one — same guarantee as self route.
export async function PATCH(request: Request) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  try {
    const body = (await request.json()) as Record<string, unknown>;
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw new BadInput("body must be a JSON object");
    const entity = normalizeName(str(body.entity, "entity", 200));
    if (!entity) throw new BadInput("entity is required");
    const kind = entityKind(entity, koshaDeps().cfg.agentNames);
    if (body.visibility !== undefined) {
      // Governance toggle: STRICT admin gate — not the fail-open isAdmin.
      if (!strictIsAdmin(user.email, process.env.KOSHA_ADMIN_EMAILS ?? "")) {
        return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
      }
      if (typeof body.visibility !== "string" || !VISIBILITIES.includes(body.visibility as Visibility)) {
        throw new BadInput("visibility must be public or restricted");
      }
      await setVisibility(getPool(), entity, body.visibility as Visibility, kind);
      return json({ entity, visibility: body.visibility });
    }
    const bio = parseBio(body); // guards non-object bodies (400, not TypeError)
    await setBio(getPool(), entity, bio, kind);
    return json({ entity, bio });
  } catch (error) {
    return errorResponse(error);
  }
}