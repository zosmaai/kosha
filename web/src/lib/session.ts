import { auth } from "./auth";

export interface CurrentUser {
  id: string;
  name: string;
  email: string;
  entity: string;
}

interface SessionApi {
  getSession(input: { headers: Headers }): Promise<{ user: Record<string, unknown> } | null>;
}

/**
 * Cookie sessions and bearer tokens both arrive as headers; the bearer plugin
 * turns the latter into a session. Kept injectable so tests need no database.
 */
export async function getUser(headers: Headers, api: SessionApi = auth.api as unknown as SessionApi): Promise<CurrentUser | null> {
  const session = await api.getSession({ headers });
  const user = session?.user;
  if (!user || typeof user.entity !== "string" || !user.entity) return null;
  return {
    id: String(user.id),
    name: String(user.name ?? ""),
    email: String(user.email ?? ""),
    entity: user.entity,
  };
}