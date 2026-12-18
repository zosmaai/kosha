import { headers } from "next/headers";
import { json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";

export async function GET() {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  return json({ entity: caller.entity, email: caller.email });
}