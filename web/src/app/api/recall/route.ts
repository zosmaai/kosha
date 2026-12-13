import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";
import { parseRecall } from "@/lib/validate";
import { recall } from "@kosha/recall";

export async function GET(request: Request) {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const { query, entity, category, limit } = parseRecall(new URL(request.url));
    const { db, embed, rerank } = koshaDeps();
    return json({ results: await recall({ db, embed, rerank }, { query, entity, category, limit }) });
  } catch (error) {
    return errorResponse(error);
  }
}