import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { isAdmin } from "@/lib/admin";
import { requireAgent } from "@/lib/agent-auth";
import { BadInput } from "@/lib/validate";
import { getBackupConfig, parseBackupRetention, parseBackupSchedule, setBackupConfig } from "@kosha/backup/config";
import { parseDestination } from "@kosha/backup/env";
import { getSecret, loadSecretsKey, setSecret } from "@kosha/secrets";
import { sidecarConfigured, sidecarRequest } from "@/lib/backup-sidecar";

/** Config + destination flag + sidecar backup list. The list degrades: the
 *  sidecar being down must not make settings unreadable. */
async function backupPayload() {
  const { db } = koshaDeps();
  const cfg = await getBackupConfig(db);
  let destinationSet: boolean | null = null;
  try {
    // getSecret resolves undefined for a missing row (never null)
    destinationSet = (await getSecret(db, loadSecretsKey(), "backup.destination")) !== undefined;
  } catch {
    destinationSet = null; // KOSHA_SECRETS_KEY unset — cannot tell
  }
  let backups: unknown[] | null = null;
  let backupsError: string | null = null;
  if (sidecarConfigured()) {
    const result = await sidecarRequest<unknown[]>("GET", "/backups");
    if (result.ok && Array.isArray(result.body)) backups = result.body;
    else backupsError = result.status === 0 ? "sidecar unreachable" : `sidecar list failed (${result.status})`;
  }
  return { schedule: cfg.schedule ?? null, retention: cfg.retention ?? null, destinationSet, backups, backupsError };
}

/** Parser errors are caller-safe messages; errorResponse maps BadInput to 400. */
function asBadInput(error: unknown): never {
  throw new BadInput(error instanceof Error ? error.message : String(error));
}

export async function GET() {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    return json(await backupPayload());
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  if (!isAdmin(caller)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  let body: Record<string, unknown>;
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
    body = raw as Record<string, unknown>;
  } catch {
    return json({ error: "backup body must be a JSON object" }, 400);
  }
  try {
    const { db } = koshaDeps();
    if (body.schedule !== undefined) {
      let schedule: string | null;
      try {
        schedule = parseBackupSchedule(body.schedule);
      } catch (error) {
        asBadInput(error);
      }
      await setBackupConfig(db, { schedule: schedule ?? null });
    }
    if (body.retention !== undefined) {
      let retention: number | null;
      try {
        retention = parseBackupRetention(body.retention);
      } catch (error) {
        asBadInput(error);
      }
      await setBackupConfig(db, { retention: retention ?? null });
    }
    if (body.destination !== undefined && body.destination !== null) {
      if (typeof body.destination !== "string" || !body.destination.trim()) {
        throw new BadInput("destination must be a non-empty JSON string");
      }
      try {
        parseDestination(body.destination.trim());
      } catch (error) {
        asBadInput(error);
      }
      await setSecret(db, loadSecretsKey(), "backup.destination", body.destination.trim());
    }
    return json(await backupPayload());
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST() {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  if (!isAdmin(caller)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  if (!sidecarConfigured()) return json({ error: "backup sidecar not configured (KOSHA_BACKUP_API_TOKEN)" }, 503);
  const result = await sidecarRequest<{ ok: boolean; retainError?: string }>("POST", "/backups");
  const status = result.ok ? 200 : result.status >= 400 ? result.status : 502;
  return json(result.body ?? { error: "backup sidecar unreachable" }, status);
}