import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Shell } from "@/components/shell";
import { MemoryForm } from "@/components/memory-form";
import { getUser } from "@/lib/session";
import { isAdmin } from "@/lib/admin";

export default async function Memories({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/memories");
  const { q } = await searchParams;

  return (
    <Shell user={user}>
      <PageHeader
        title="Memories"
        description="Search what the company has stored, and add the next durable fact, lesson or how-to."
      />
      <MemoryForm q={q ?? ""} admin={isAdmin(user)} />
    </Shell>
  );
}