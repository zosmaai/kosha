import { headers } from "next/headers";
import { ADAPTERS } from "@kosha/adapters";
import { errorResponse, json } from "@/lib/http";
import { getUser } from "@/lib/session";
import { koshaDeps } from "@/lib/kosha";
import { getSecret, loadSecretsKey } from "@kosha/secrets";
import { entityExists, getSource, updateSource, SourceConfigError } from "@kosha/sources";
import { isAdmin } from "@/lib/admin";
import { parseSourcePatch } from "@/lib/sources";

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  if (!isAdmin(user)) return json({ error: "sources admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  const { id } = await ctx.params;
  try {
    const patch = parseSourcePatch(await request.json());
    const { db } = koshaDeps();
    const existing = await getSource(db, id);
    if (!existing) return json({ error: "no such source" }, 404);
    if (patch.config !== undefined) {
      const adapter = ADAPTERS[existing.adapter];
      if (!adapter) return json({ error: `source has unknown adapter "${existing.adapter}"` }, 500);
      try {
        patch.config = adapter.parseConfig(patch.config);
      } catch (error) {
        if (error instanceof SourceConfigError) return json({ error: error.message }, 400);
        throw error;
      }
      // Per-item entity overrides (spec §C2) must exist, same rule as POST.
      for (const ref of adapter.entityRefs?.(patch.config) ?? []) {
        if (!(await entityExists(db, ref))) {
          return json({ error: `entity "${ref}" (mailbox override) does not exist — add the person first (/users)` }, 400);
        }
      }
    }
    if (patch.secret) {
      const stored = await getSecret(db, loadSecretsKey(), patch.secret);
      if (stored === undefined) {
        return json({ error: `secret "${patch.secret}" not found — store it first (npm run sources -- store-key)` }, 400);
      }
    }
    const row = await updateSource(db, id, patch);
    return json({ source: row });
  } catch (error) {
    return errorResponse(error);
  }
}