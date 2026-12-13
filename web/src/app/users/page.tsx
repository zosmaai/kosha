import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Shell } from "@/components/shell";
import { UsersAdmin } from "@/components/users-admin";
import { getPool } from "@/lib/pool";
import { getUser } from "@/lib/session";

export default async function UsersPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/users");
  const { rows } = await getPool().query<{ id: string; name: string; email: string; entity: string }>(
    `SELECT id, name, email, entity, "createdAt" AS "createdAt" FROM "user" ORDER BY "createdAt"`,
  );
  return (
    <Shell user={user}>
      <PageHeader
        title="People"
        description="Every person who may sign in. The pi extension does not use this list yet — it still talks to the database directly."
      />
      <UsersAdmin initial={rows} me={user.id} />
    </Shell>
  );
}