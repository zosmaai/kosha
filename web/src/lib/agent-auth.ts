import { getUser } from "./session";
import { getPool } from "./pool";
import { resolveUploadToken } from "./upload-token";

export interface AgentCaller {
  entity: string;
  email: string;
  viaToken: boolean;
}

/** Bearer token first, then session cookie. Null = not signed in. */
export async function requireAgent(headers: Headers): Promise<AgentCaller | null> {
  const auth = headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    const resolved = await resolveUploadToken(getPool(), auth.slice("Bearer ".length));
    if (resolved) return { entity: resolved.entity, email: resolved.email, viaToken: true };
  }
  const user = await getUser(headers);
  if (user) return { entity: user.entity, email: user.email, viaToken: false };
  return null;
}