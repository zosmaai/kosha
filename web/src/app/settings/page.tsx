import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Shell } from "@/components/shell";
import { SettingsForm } from "@/components/settings-form";
import { getUser } from "@/lib/session";

export default async function SettingsPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/settings");
  return (
    <Shell user={user}>
      <PageHeader
        title="Settings"
        description="Recall and judge knobs. Overrides live in the database and win over env/file config — effective immediately, no restart. Reverting a field falls back to the env value."
      />
      <SettingsForm />
    </Shell>
  );
}
