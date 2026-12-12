import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { safePath } from "@/lib/paths";
import { SignInButton } from "@/components/sign-in-button";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ callbackURL?: string; error?: string }>;
}) {
  const session = await auth.api.getSession({ headers: await headers() });
  const { callbackURL, error } = await searchParams;
  if (session) redirect(safePath(callbackURL) ?? "/graph");

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-8">
      <h1 className="text-2xl font-semibold">kosha</h1>
      <p className="text-muted-foreground text-sm">
        Company memory. Sign in with your work Google account.
      </p>
      {error ? (
        <p className="text-sm text-red-500">
          Sign-in was refused: {error === "signup_disabled" ? "sign-up is disabled — ask an admin to add you" : error}
        </p>
      ) : null}
      <SignInButton callbackURL={safePath(callbackURL) ?? "/graph"} />
    </main>
  );
}