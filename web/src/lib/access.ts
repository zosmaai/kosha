import { strictIsAdmin, type ViewerScope } from "@kosha/access";
import type { Db } from "@kosha/db";
import { normalizeName } from "@kosha/entities";
import { getSettings } from "@kosha/settings";

/**
 * Resolve a caller's governance scope: the accessControl flag (DB settings
 * row, off when the table is missing) + the STRICT admin check (unset list =
 * no admins). Never web/src/lib/admin.ts isAdmin — that one is fail-open.
 */
export async function viewerScope(
  db: Pick<Db, "query">,
  user: { entity: string; email?: string },
): Promise<ViewerScope> {
  let enabled = false;
  try {
    const settings = await getSettings(db);
    enabled = settings.accessControl === true;
  } catch {
    // settings table missing (pre-migration DB): flag stays off
  }
  return {
    gated: enabled,
    callerEntity: normalizeName(user.entity),
    isAdmin: strictIsAdmin(user.email, process.env.KOSHA_ADMIN_EMAILS ?? ""),
  };
}