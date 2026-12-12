import { headers } from "next/headers";
import { redirect } from "next/navigation";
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
      <UsersAdmin initial={rows} me={user.id} />
    </Shell>
  );
}