import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { runtimeDeps } from "@/lib/kosha";
import { parseCapture } from "@/lib/validate";
import { enqueueCapture } from "@kosha/capture-queue";

/** ZOS-397: durable enqueue + 202. The LLM pipeline (distill → validate →
 *  remember) runs in the instrumentation drain; see src/capture-queue.ts. */
export async function POST(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const { turns, provenance } = parseCapture((await request.json()) as Record<string, unknown>);
    const deps = await runtimeDeps();
    const id = await enqueueCapture(deps.db, caller.entity, provenance, turns);
    return json({ queued: id }, 202);
  } catch (error) {
    return errorResponse(error);
  }
}