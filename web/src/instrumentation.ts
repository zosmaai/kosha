import { captureTurns } from "@kosha/capture";
import { linkStored } from "@kosha/edges";
import { remember } from "@kosha/remember";
import { startCaptureDrain } from "@kosha/capture-queue";
import { runtimeDeps } from "@/lib/kosha";

/** ZOS-397: drain the capture queue in the web process. register() runs once
 *  per server process; the drainer is self-scheduling and never overlaps.
 *  Deps are captured at boot — dashboard judge-endpoint changes need a restart. */
export async function register(): Promise<void> {
  try {
    const deps = await runtimeDeps();
    startCaptureDrain({
      db: deps.db,
      capture: async (row) => {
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
                  // Stamps the route used to apply: by must stay the caller,
                  // validation forced "run" (captureTurns never calls remember
                  // without a validator), cwd/model unset for captures.
                  provenance: { ...row.provenance, by: row.entity, validation: "run", cwd: "", model: null },
                },
                { category, content, entity: row.entity },
              ),
          },
          { turns: row.turns },
        );
        // Best-effort linkage (spec §B1): a lost edge never fails the capture.
        try {
          await linkStored(deps.db, null, outcome.stored.flatMap((r) => ("id" in r ? [r.id] : [])));
        } catch {
          // ignore — B2 can re-derive edges from memories + provenance
        }
        return outcome;
      },
      log: (line) => console.log(line),
    });
  } catch (error) {
    // A bad config must not prevent the server from booting (register() throwing
    // aborts prepare()); the route keeps enqueueing, the drain just never starts.
    console.error(`[capture-queue] drain not started: ${error instanceof Error ? error.message : String(error)}`);
  }
}