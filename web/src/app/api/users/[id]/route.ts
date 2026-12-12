import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { getPool } from "@/lib/pool";
import { getUser } from "@/lib/session";

export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const me = await getUser(await headers());
  if (!me) return json({ error: "not signed in" }, 401);
  const { id } = await ctx.params;
  if (id === me.id) return json({ error: "you cannot remove yourself" }, 400);
  try {
    const { rowCount } = await getPool().query(`DELETE FROM "user" WHERE id = $1`, [id]);
    if (!rowCount) return json({ error: "no such user" }, 404);
    return new Response(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}