import { headers } from "next/headers";
import { json } from "@/lib/http";
import { isAdmin } from "@/lib/admin";
import { requireAgent } from "@/lib/agent-auth";
import { sidecarConfigured, sidecarRequest } from "@/lib/backup-sidecar";

/** Restore-to-any-point (Phase 9 / E2): forwards the target to the sidecar,
 *  which stages WAL + marker into backup-staging. NEVER touches the live
 *  database (locked decision): starting the restored instance (compose
 *  profile `restore`) and cutover are manual runbook steps. The sidecar
 *  re-validates the body authoritatively; this route only pre-filters the
 *  picker's shape so obvious mistakes 400 here. */
export async function POST(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  if (!isAdmin(caller)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  if (!sidecarConfigured()) return json({ error: "backup sidecar not configured (KOSHA_BACKUP_API_TOKEN)" }, 503);
  let body: Record<string, unknown>;
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
    body = raw as Record<string, unknown>;
  } catch {
    return json({ error: "restore body must be a JSON object" }, 400);
  }
  const time = body.recoveryTargetTime;
  if (time !== undefined && (typeof time !== "string" || Number.isNaN(Date.parse(time)))) {
    return json({ error: "recoveryTargetTime must be an ISO timestamp" }, 400);
  }
  const result = await sidecarRequest<{ backup: string; staged: number }>("POST", "/restore", body);
  if (!result.ok) {
    return json(result.body ?? { error: "restore staging failed" }, result.status >= 400 ? result.status : 502);
  }
  return json({
    ...(result.body ?? {}),
    note: "Staged on the sidecar. Start the restore instance manually (docker compose up -d db-restore), then follow the cutover runbook in docs/backup.md — the dashboard never touches live data.",
  });
}