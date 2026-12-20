import { headers } from "next/headers";
import { json } from "@/lib/http";
import { isAdmin } from "@/lib/admin";
import { requireAgent } from "@/lib/agent-auth";
import { koshaDeps } from "@/lib/kosha";
import { MemoryNotActiveError, redact } from "@kosha/redact";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Admin-only redaction (Phase 9 / E3): supersede a memory with a
 *  `[redacted]` tombstone — the active view loses it; the original row stays
 *  in the DB until retention expires (docs/backup.md §Export/import). */
export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  if (!isAdmin(caller)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  const { id } = await ctx.params;
  // Malformed uuid would hit Postgres 22P02 → 500; it is simply not found.
  if (!UUID.test(id)) return json({ error: "memory not found or already superseded" }, 404);
  const { db, embed } = koshaDeps();
  try {
    const result = await redact(
      { db, embed, provenance: { session_id: null, machine: "web", cwd: "", model: null, by: caller.email } },
      id,
    );
    return json({ ok: true, tombstoneId: result.tombstoneId });
  } catch (error) {
    // 404 only for the library's not-active case (by type); anything else
    // (embed/DB outage) is a 500 — a catch-all 404 would hide real failures.
    if (error instanceof MemoryNotActiveError) {
      return json({ error: "memory not found or already superseded" }, 404);
    }
    // House rule (lib/http.ts): never echo internal text (DSN, SQL, endpoints).
    console.error(error);
    return json({ error: "internal error" }, 500);
  }
}