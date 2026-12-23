import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Shell } from "@/components/shell";
import { UsersAdmin } from "@/components/users-admin";
import { getPool } from "@/lib/pool";
import { getUser } from "@/lib/session";
import { strictIsAdmin } from "@kosha/access";

export default async function UsersPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/users");
  const { rows } = await getPool().query<{ id: string; name: string; email: string; entity: string; bio: string | null; visibility: string | null }>(
    `SELECT u.id, u.name, u.email, u.entity, e.bio, e.visibility, u."createdAt" AS "createdAt"
     FROM "user" u LEFT JOIN entities e ON e.name = lower(regexp_replace(btrim(u.entity), '\\s+', ' ', 'g'))
     ORDER BY u."createdAt"`,
  );
  const mcpUrl = `${process.env.BETTER_AUTH_URL ?? "http://localhost:3000"}/api/mcp`;
  return (
    <Shell user={user}>
      <PageHeader
        title="People"
        description="Every person who may sign in. Google sign-in only links to a user added here — unknown accounts are rejected."
      />
      <UsersAdmin initial={rows} me={user.id} admin={strictIsAdmin(user.email, process.env.KOSHA_ADMIN_EMAILS ?? "")} />
      <section className="mt-8 flex flex-col gap-2">
        <h2 className="font-display text-[18px]">Connect with pi</h2>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          On your own machine, after an admin has added you above. Sign in with the Google account on your row.
        </p>
        <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-[12px] leading-relaxed">
          {`pi mcp add kosha --url ${mcpUrl}\npi mcp login kosha`}
        </pre>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          Setting up your own machine? Sign in and open <code className="font-mono">/setup</code> — it shows
          these commands plus a one-shot upload of your session history. Headless machine?{" "}
          <code className="font-mono">pi mcp login kosha</code> prints a URL — open it anywhere, approve, and
          paste the redirected URL back. The tools then arrive as{" "}
          <code className="font-mono">mcp__kosha__remember</code>, <code className="font-mono">mcp__kosha__recall</code>,{" "}
          <code className="font-mono">mcp__kosha__profile</code> and <code className="font-mono">mcp__kosha__whoami</code>.
        </p>
      </section>
    </Shell>
  );
}