import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { koshaDeps } from "@/lib/kosha";
import { viewerScope } from "@/lib/access";
import { BadInput } from "@/lib/validate";
import { CATEGORIES, type Category } from "@kosha/types";
import { profile } from "@kosha/profile";

export async function GET(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const url = new URL(request.url);
    const entity = (url.searchParams.get("entity") ?? "").trim();
    if (!entity) throw new BadInput("entity is required");
    const raw = url.searchParams.get("category");
    const category = raw && CATEGORIES.includes(raw as Category) ? (raw as Category) : undefined;
    const { db } = koshaDeps();
    return json(await profile({ db }, { entity, category, scope: await viewerScope(db, caller) }));
  } catch (error) {
    return errorResponse(error);
  }
}