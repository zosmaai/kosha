import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { runtimeDeps } from "@/lib/kosha";
import { parseCapture } from "@/lib/validate";
import { captureTurns } from "@kosha/capture";
import { linkStored } from "@kosha/edges";
import { remember } from "@kosha/remember";

export async function POST(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const { turns, provenance } = parseCapture((await request.json()) as Record<string, unknown>);
    const deps = await runtimeDeps();
    const outcome = await captureTurns(
      {
        distill: deps.distill,
        validate: deps.validate,
        remember: (category, content) =>
          remember(
            {
              db: deps.db,
              cfg: deps.cfg,
              embed: deps.embed,
              judge: deps.judge,
              // Always "run": captureTurns never calls remember without a
              // validator. entity is passed explicitly — remember() defaults
              // entity to cfg.self, not provenance.by, and by must stay the
              // caller.
              provenance: { ...provenance, cwd: "", model: null, by: caller.entity, validation: "run" },
            },
            { category, content, entity: caller.entity },
          ),
      },
      { turns },
    );
    // Best-effort linkage (spec §B1): same-source insights get related edges;
    // a lost edge never fails the capture.
    try {
      // captureTurns' remember callback never runs remember's internal
      // validator, so no rejected result can appear here; narrow for the type.
      await linkStored(deps.db, null, outcome.stored.flatMap((r) => ("id" in r ? [r.id] : [])));
    } catch {
      // ignore — B2 can re-derive edges from memories + provenance
    }
    return json({ stored: outcome.stored, rejected: outcome.rejected, unvalidated: outcome.unvalidated });
  } catch (error) {
    return errorResponse(error);
  }
}
