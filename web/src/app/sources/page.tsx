import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Shell } from "@/components/shell";
import { SourcesAdmin } from "@/components/sources-admin";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";
import { listSources } from "@kosha/sources";

export default async function SourcesPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/sources");
  const { db } = koshaDeps();
  const sources = await listSources(db);
  return (
    <Shell user={user}>
      <PageHeader
        title="Sources"
        description="What kosha pulls: adapters, scopes, schedules. Enabled sources run on the worker service; secrets are encrypted via the D0 store."
      />
      <SourcesAdmin initial={sources} />
    </Shell>
  );
}
