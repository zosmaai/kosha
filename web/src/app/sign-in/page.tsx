"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { SignInButton } from "@/components/sign-in-button";
import { Brand } from "@/components/brand";

function SignInForm() {
  const query = useSearchParams().toString();
  const callbackURL = query.length > 0 ? `/api/auth/oauth2/authorize?${query}` : "/graph";
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 p-8">
      <div className="flex flex-col gap-2">
        <Brand />
        <h1 className="text-xl font-semibold">Sign in to Kosha</h1>
        <p className="text-sm text-muted-foreground">
          An application is asking for access to company memory. Sign in to review the request.
        </p>
      </div>
      <SignInButton callbackURL={callbackURL} />
    </main>
  );
}

export default function SignInPage() {
  return (
    <Suspense>
      <SignInForm />
    </Suspense>
  );
}