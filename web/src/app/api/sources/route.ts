import { headers } from "next/headers";
import { ADAPTERS } from "@kosha/adapters";
import { errorResponse, json } from "@/lib/http";
import { getUser } from "@/lib/session";
import { koshaDeps } from "@/lib/kosha";
import { getSecret, loadSecretsKey } from "@kosha/secrets";
import { entityExists, insertSource, listSources, SourceConfigError } from "@kosha/sources";
import { isAdmin } from "@/lib/admin";
import { parseSourceInput } from "@/lib/sources";

export async function GET() {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const { db } = koshaDeps();
    return json({ sources: await listSources(db) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  if (!isAdmin(user)) return json({ error: "sources admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  try {
    const input = parseSourceInput(await request.json());
    const adapter = ADAPTERS[input.adapter];
    if (!adapter) return json({ error: `unknown adapter "${input.adapter}" (known: ${Object.keys(ADAPTERS).join(", ")})` }, 400);
    let config: Record<string, unknown>;
    try {
      config = adapter.parseConfig(input.config);
    } catch (error) {
      if (error instanceof SourceConfigError) return json({ error: error.message }, 400);
      throw error;
    }
    const { db } = koshaDeps();
    if (!(await entityExists(db, input.entity))) {
      return json({ error: `entity "${input.entity}" does not exist — add the person first (/users)` }, 400);
    }
    // Per-item entity overrides (spec §C2) must exist, same rule as above.
    for (const ref of adapter.entityRefs?.(config) ?? []) {
      if (!(await entityExists(db, ref))) {
        return json({ error: `entity "${ref}" (mailbox override) does not exist — add the person first (/users)` }, 400);
      }
    }
    if (input.secret) {
      const stored = await getSecret(db, loadSecretsKey(), input.secret);
      if (stored === undefined) {
        return json({ error: `secret "${input.secret}" not found — store it first (npm run sources -- store-key)` }, 400);
      }
    }
    const row = await insertSource(db, { ...input, config });
    return json({ source: row }, 201);
  } catch (error) {
    return errorResponse(error);
  }
}