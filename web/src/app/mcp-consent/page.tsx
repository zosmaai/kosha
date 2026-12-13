"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@ui-sdk/react/button";

type ConsentResponse = { url?: string };

function ConsentForm() {
  const params = useSearchParams();
  const clientId = params.get("client_id") ?? "";
  const scope = params.get("scope") ?? "";
  const oauthQuery = params.toString();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  const respond = async (accept: boolean) => {
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Omitting `scope` keeps it absent: the endpoint rejects a scope string it never issued.
        body: JSON.stringify({ accept, ...(scope.length > 0 ? { scope } : {}), oauth_query: oauthQuery }),
      });
      const result = (await response.json()) as ConsentResponse;
      const redirectTo = result.url;
      if (redirectTo) window.location.href = redirectTo;
      else throw new Error(`consent failed: ${response.status}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Consent request failed");
      setPending(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 p-8">
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold">Authorize access</h1>
        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{clientId || "An AI assistant"}</span> wants to read and
          write company memory as you.
        </p>
        {scope.length > 0 && (
          <p className="rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
            Requested scopes: {scope}
          </p>
        )}
        {error.length > 0 && (
          <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <Button disabled={pending} onClick={() => respond(true)}>
          Allow access
        </Button>
        <Button disabled={pending} onClick={() => respond(false)}>
          Deny
        </Button>
      </div>
    </main>
  );
}

export default function McpConsentPage() {
  return (
    <Suspense>
      <ConsentForm />
    </Suspense>
  );
}