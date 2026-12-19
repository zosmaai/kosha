import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { getUser } from "@/lib/session";
import { koshaDeps } from "@/lib/kosha";
import { isAdmin } from "@/lib/admin";
import { GoogleAuthError, parseServiceAccount } from "@kosha/google";
import { loadSecretsKey, setSecret } from "@kosha/secrets";

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9/_-]*$/;

/** Store a D0 secret from the dashboard (Phase 7 / D1): name + plaintext,
 *  encrypted at rest. Mirrors the CLI store-key rules, including the
 *  google-name heuristic. */
export async function POST(request: Request) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  if (!isAdmin(user)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const name = body.name;
    const value = body.value;
    if (typeof name !== "string" || !NAME_RE.test(name) || name.length > 100) {
      return json({ error: "name must match [A-Za-z0-9/_-] (at most 100 chars)" }, 400);
    }
    if (typeof value !== "string" || !value.trim() || value.length > 20_000) {
      return json({ error: "value must be a non-empty string (at most 20000 chars)" }, 400);
    }
    // shortcut: parity with CLI store-key heuristic — google-shaped names get
    // service-account validation; a wrong shape here saves a broken worker tick.
    if (/google/i.test(name)) {
      try {
        parseServiceAccount(value.trim());
      } catch (error) {
        if (error instanceof GoogleAuthError) return json({ error: error.message }, 400);
        throw error;
      }
    }
    const { db } = koshaDeps();
    // Non-google values are opaque credentials: store verbatim (trailing whitespace can be meaningful).
    await setSecret(db, loadSecretsKey(), name, value);
    return json({ stored: name }, 201);
  } catch (error) {
    return errorResponse(error);
  }
}
