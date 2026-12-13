import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";
import { parseRemember } from "@/lib/validate";
import { remember } from "@kosha/remember";

export async function POST(request: Request) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  try {
    const body = parseRemember((await request.json()) as Record<string, unknown>);
    const result = await remember(
      { ...koshaDeps(), provenance: { ...body.provenance, by: user.entity } },
      { category: body.category, content: body.content, entity: body.entity ?? user.entity, kind: body.kind },
    );
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}