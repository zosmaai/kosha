import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Shell } from "@/components/shell";
import { BackupAdmin } from "@/components/backup-admin";
import { getUser } from "@/lib/session";

export default async function BackupPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/backup");
  return (
    <Shell user={user}>
      <PageHeader
        title="Backup"
        description="Schedule, retention and destination for the backup sidecar, the backup list, and restore-to-any-point. Restore stages a separate instance — it never touches live data; starting it and cutover are manual runbook steps (docs/backup.md)."
      />
      <BackupAdmin />
    </Shell>
  );
}