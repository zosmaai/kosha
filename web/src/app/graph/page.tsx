import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { GraphCanvas } from "@/components/graph-canvas";
import { Shell } from "@/components/shell";
import { getUser } from "@/lib/session";

export default async function GraphPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/graph");
  return (
    <Shell user={user}>
      <GraphCanvas />
    </Shell>
  );
}