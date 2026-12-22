import type { CaptureTurn } from "./capture";
import type { Db } from "./db";

export interface QueueRow {
  id: string;
  entity: string;
  /** Exactly what parseCapture returns — remember()'s provenance needs the typed fields. */
  provenance: { session_id: string | null; machine: string };
  turns: CaptureTurn[];
  attempts: number;
}

/** What the worker needs back from capture: enough to decide delete vs requeue. */
export interface CaptureOutcomeLite {
  stored: unknown[];
  rejected: number;
  unvalidated: number;
}

export const MAX_ATTEMPTS = 5;
export const STALE_MINUTES = 5;

export async function enqueueCapture(
  db: Db,
  entity: string,
  provenance: { session_id: string | null; machine: string },
  turns: CaptureTurn[],
): Promise<string> {
  const rows = await db.query<{ id: string }>(
    "INSERT INTO capture_queue (entity, provenance, turns) VALUES ($1, $2::jsonb, $3::jsonb) RETURNING id",
    [entity, JSON.stringify(provenance), JSON.stringify(turns)],
  );
  return rows[0]!.id;
}

export interface DrainDeps {
  db: Db;
  /** Runs the full pipeline for one row (captureTurns + linkStored + remember stamps). */
  capture: (row: QueueRow) => Promise<CaptureOutcomeLite>;
  log?: (line: string) => void;
}

/** Drain one row. Returns false when the queue is empty. */
export async function drainOnce(deps: DrainDeps): Promise<boolean> {
  // shortcut: FOR UPDATE SKIP LOCKED runs in autocommit — the lock releases
  // before the claim UPDATE below. Safe for one web process; upgrade to a
  // single UPDATE...RETURNING claim if a second drainer ever appears.
  const rows = await deps.db.query<QueueRow>(
    `SELECT id, entity, provenance, turns, attempts
       FROM capture_queue
      WHERE status = 'queued'
         OR (status = 'processing' AND claimed_at < now() - ($1) * interval '1 minute')
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1`,
    [STALE_MINUTES],
  );
  const row = rows[0];
  if (!row) return false;
  if (row.attempts >= MAX_ATTEMPTS) {
    await deps.db.query("UPDATE capture_queue SET status = 'failed' WHERE id = $1", [row.id]);
    deps.log?.(`[capture-queue] giving up on ${row.id} after ${row.attempts} attempts — left as failed`);
    return true;
  }
  await deps.db.query(
    "UPDATE capture_queue SET status = 'processing', claimed_at = now(), attempts = attempts + 1 WHERE id = $1",
    [row.id],
  );
  try {
    const outcome = await deps.capture(row);
    if (outcome.unvalidated > 0) {
      // Validator/embed outage: retry instead of silently dropping candidates
      // (curation invariant: unvalidated → source kept for retry).
      await deps.db.query("UPDATE capture_queue SET status = 'queued' WHERE id = $1", [row.id]);
    } else {
      await deps.db.query("DELETE FROM capture_queue WHERE id = $1", [row.id]);
    }
  } catch (error) {
    // Row stays 'processing'; the stale window (§ spec 3) returns it to the pool.
    deps.log?.(`[capture-queue] ${row.id} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return true;
}

/** Self-scheduling poller: the next tick is armed only after the drain settles,
 *  so ticks can never overlap (single-slot decision endpoint). Returns stop(). */
export function startCaptureDrain(deps: DrainDeps, intervalMs = 1000): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const tick = async (): Promise<void> => {
    if (stopped) return;
    try {
      await drainOnce(deps);
    } catch (error) {
      deps.log?.(`[capture-queue] drain error: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!stopped) timer = setTimeout(() => void tick(), intervalMs);
  };
  timer = setTimeout(() => void tick(), intervalMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}