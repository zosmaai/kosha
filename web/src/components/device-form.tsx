"use client";

import { useState } from "react";
import { Button } from "@ui-sdk/react/button";

export function DeviceForm({ code, signedIn }: { code: string; signedIn: boolean }) {
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function respond(action: "approve" | "deny") {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/auth/device/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userCode: code }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `request failed: ${response.status}`);
      }
      setMessage(`Device ${code} ${action === "approve" ? "approved" : "denied"}.`);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  if (!code) return <p className="text-sm text-muted-foreground">No device code in the URL.</p>;
  if (!signedIn) {
    return <p className="text-sm">Sign in first, then reopen this page to approve code {code}.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        Device <span className="font-mono">{code}</span> wants to sign in.
      </p>
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => respond("approve")}>
          Approve
        </Button>
        <Button disabled={busy} onClick={() => respond("deny")}>
          Deny
        </Button>
      </div>
      {message ? <p className="text-sm">{message}</p> : null}
    </div>
  );
}