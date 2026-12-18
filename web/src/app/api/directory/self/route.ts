import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { getPool } from "@/lib/pool";
import { parseBio } from "@/lib/validate";
import { setBio } from "@/lib/directory";
import { normalizeName } from "@kosha/entities";

export async function PATCH(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const bio = parseBio((await request.json()) as Record<string, unknown>);
    await setBio(getPool(), normalizeName(caller.entity), bio);
    return json({ entity: caller.entity, bio });
  } catch (error) {
    return errorResponse(error);
  }
}