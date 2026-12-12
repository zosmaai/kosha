import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { getPool } from "@/lib/pool";
import { getUser } from "@/lib/session";
import { createUser } from "@/lib/users";

export async function GET() {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const { rows } = await getPool().query(
      `SELECT id, name, email, entity, "createdAt" AS "createdAt" FROM "user" ORDER BY "createdAt"`,
    );
    return json({ users: rows });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const body = (await request.json()) as { email?: string; name?: string; entity?: string };
    const { cfg } = koshaDeps();
    const user = await createUser(
      getPool(),
      { email: body.email ?? "", name: body.name ?? "", entity: body.entity ?? "" },
      { allowedDomains: cfg.allowedDomains, agentNames: cfg.agentNames },
    );
    return json({ user }, 201);
  } catch (error) {
    return errorResponse(error);
  }
}