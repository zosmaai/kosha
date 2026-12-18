import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { getPool } from "@/lib/pool";
import { koshaDeps } from "@/lib/kosha";
import { parseBio } from "@/lib/validate";
import { entityKind, setBio } from "@/lib/directory";
import { normalizeName } from "@kosha/entities";

export async function PATCH(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const bio = parseBio((await request.json()) as Record<string, unknown>);
    // An agent introducing itself must not get a human entities row.
    await setBio(getPool(), normalizeName(caller.entity), bio, entityKind(caller.entity, koshaDeps().cfg.agentNames));
    return json({ entity: caller.entity, bio });
  } catch (error) {
    return errorResponse(error);
  }
}