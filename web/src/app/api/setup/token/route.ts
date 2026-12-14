import { headers } from "next/headers";
import { json } from "@/lib/http";
import { getPool } from "@/lib/pool";
import { getUser } from "@/lib/session";
import { issueUploadToken, listUploadTokens, revokeAllUploadTokens } from "@/lib/upload-token";

export async function GET() {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  try {
    return json({ tokens: await listUploadTokens(getPool(), user.id) });
  } catch (error) {
    console.error(error);
    return json({ error: "internal error" }, 500);
  }
}

export async function POST() {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  try {
    // Shown once; the DB keeps only the hash.
    return json({ token: await issueUploadToken(getPool(), user.id) }, 201);
  } catch (error) {
    console.error(error);
    return json({ error: "internal error" }, 500);
  }
}

export async function DELETE() {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  try {
    return json({ revoked: await revokeAllUploadTokens(getPool(), user.id) });
  } catch (error) {
    console.error(error);
    return json({ error: "internal error" }, 500);
  }
}
