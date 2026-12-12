import { headers } from "next/headers";
import { Shell } from "@/components/shell";
import { DeviceForm } from "@/components/device-form";
import { getUser } from "@/lib/session";

export default async function DevicePage({ searchParams }: { searchParams: Promise<{ user_code?: string }> }) {
  const user = await getUser(await headers());
  const { user_code: code } = await searchParams;
  if (!user) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-8">
        <DeviceForm code={code ?? ""} signedIn={false} />
      </main>
    );
  }
  return (
    <Shell user={user}>
      <DeviceForm code={code ?? ""} signedIn />
    </Shell>
  );
}