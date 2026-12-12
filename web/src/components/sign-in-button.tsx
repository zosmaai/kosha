"use client";

import { Button } from "@ui-sdk/react/button";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";

export function SignInButton({ callbackURL }: { callbackURL: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const { error } = await authClient.signIn.social({ provider: "google", callbackURL });
        if (error) {
          setBusy(false);
          // POST-level failures only. disableSignUp is enforced at the OAuth
          // callback, which lands on the sign-in page as /?error=signup_disabled.
          window.location.assign(`/?error=${encodeURIComponent(error.message ?? "sign-in failed")}`);
        }
      }}
    >
      {busy ? "Redirecting…" : "Continue with Google"}
    </Button>
  );
}