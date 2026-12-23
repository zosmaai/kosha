import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { runtimeDeps } from "@/lib/kosha";
import { viewerScope } from "@/lib/access";
import { parseRecall } from "@/lib/validate";
import { recall } from "@kosha/recall";

export async function GET(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const input = parseRecall(new URL(request.url));
    const { db, embed, rerank, recallMinScore, recallWeights } = await runtimeDeps();
    const scope = await viewerScope(db, caller);
    const results = await recall(
      { db, embed, rerank, minScore: recallMinScore, weights: recallWeights },
      {
        query: input.query,
        entity: input.entity,
        category: input.category,
        kind: input.kind,
        since: input.since,
        limit: input.limit,
        rerank: input.rerank,
        scope,
      },
    );
    return json({ results });
  } catch (error) {
    return errorResponse(error);
  }
}