import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { MemoryForm } from "@/components/memory-form";
import { getUser } from "@/lib/session";

export default async function Memories({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/memories");
  const { q } = await searchParams;

  return (
    <Shell user={user}>
      <MemoryForm q={q ?? ""} />
    </Shell>
  );
}