"use client";

import { useEffect, useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { harnessCommands, installCommand } from "@/lib/connect-commands";

interface TokenMeta {
  id: string;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

const HARNESS_COMMANDS = harnessCommands();

export function SetupPanel({ mcpUrl }: { mcpUrl: string }) {
  const [tokens, setTokens] = useState<TokenMeta[] | null>(null);
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/setup/token")
      .then((r) => r.json())
      .then((body) => setTokens(Array.isArray(body.tokens) ? body.tokens : []))
      .catch(() => setTokens([]));
  }, []);

  async function call(method: "POST" | "DELETE") {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/setup/token", { method });
      const body = (await response.json()) as { token?: string; revoked?: number; error?: string };
      if (!response.ok) throw new Error(body.error ?? `${method} failed: ${response.status}`);
      if (method === "POST" && body.token) setFreshToken(body.token);
      if (method === "DELETE") setFreshToken(null);
      const list = await fetch("/api/setup/token").then((r) => r.json());
      setTokens(Array.isArray(list.tokens) ? list.tokens : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h2 className="font-display text-[18px]">1 · Connect the kosha MCP server</h2>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          On your own machine, in pi. Sign in with the Google account an admin added on the People page.
        </p>
        <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-[12px] leading-relaxed">
          {`pi mcp add kosha --url ${mcpUrl}\npi mcp login kosha`}
        </pre>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-display text-[18px]">2 · Upload your session history (optional)</h2>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          Generates an upload token. The kosha sync engine then backs up your pi, claude code and opencode
          sessions and pushes them to the server. Your agent can run this for you after the login above
          succeeds. The token is shown once and can be revoked.
        </p>
        <div className="flex gap-2">
          <Button disabled={busy} onClick={() => call("POST")}>
            {freshToken ? "New token" : "Generate upload token"}
          </Button>
          <Button disabled={busy} onClick={() => call("DELETE")} className="border">
            Revoke all
          </Button>
        </div>
        {freshToken ? (
          <div className="flex flex-col gap-2">
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              Recommended — from a clone of the kosha repo, this installs the sync engine and kicks off a
              full backup of everything already on disk:
            </p>
            <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-[12px] leading-relaxed">
              {installCommand(freshToken)}
            </pre>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              Then install the adapter for each harness you use:
            </p>
            <Tabs defaultValue="pi">
              <TabsList aria-label="Harness" className="flex gap-1">
                {HARNESS_COMMANDS.map((h) => (
                  <TabsTab key={h.id} value={h.id} className="rounded-md px-2.5 py-1 text-[12px]">
                    {h.label}
                  </TabsTab>
                ))}
              </TabsList>
              {HARNESS_COMMANDS.map((h) => (
                <TabsPanel key={h.id} value={h.id}>
                  <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-[12px] leading-relaxed">
                    {h.command}
                  </pre>
                </TabsPanel>
              ))}
            </Tabs>
          </div>
        ) : null}
        {tokens ? (
          <ul className="text-[12px] text-muted-foreground">
            {tokens.length === 0 ? (
              <li>No tokens yet.</li>
            ) : (
              tokens.map((t) => (
                <li key={t.id}>
                  {t.revokedAt ? "revoked" : "active"} · created {new Date(t.createdAt).toLocaleDateString()}
                  {t.lastUsedAt ? ` · last used ${new Date(t.lastUsedAt).toLocaleDateString()}` : ""}
                </li>
              ))
            )}
          </ul>
        ) : null}
        {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
      </section>
    </div>
  );
}
