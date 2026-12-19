"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SourceRow } from "@kosha/sources";

type ScheduleMode = "on-change" | "cron";

interface GoogleDraft {
  mailboxes: { email: string; entity: string; query: string }[];
  folders: { id: string }[];
  spaces: { name: string }[];
  chatSubject: string;
}

interface Draft {
  adapter: string;
  entity: string;
  secret: string;
  mode: ScheduleMode;
  cron: string;
  google: GoogleDraft;
}

const emptyGoogle: GoogleDraft = { mailboxes: [], folders: [], spaces: [], chatSubject: "" };

function draftFrom(row: SourceRow | null): Draft {
  const config = (row?.config ?? {}) as {
    mailboxes?: { email: string; entity?: string; query?: string }[];
    folders?: { id: string }[];
    spaces?: { name: string }[];
    chatSubject?: string;
  };
  const schedule = (row?.schedule ?? { mode: "on-change" }) as { mode: ScheduleMode; cron?: string };
  return {
    adapter: row?.adapter ?? "google",
    entity: row?.entity ?? "",
    secret: row?.secret ?? "",
    mode: schedule.mode,
    cron: schedule.cron ?? "",
    google: {
      mailboxes: (config.mailboxes ?? []).map((m) => ({ email: m.email, entity: m.entity ?? "", query: m.query ?? "" })),
      folders: (config.folders ?? []).map((f) => ({ id: f.id })),
      spaces: (config.spaces ?? []).map((s) => ({ name: s.name })),
      chatSubject: config.chatSubject ?? "",
    },
  };
}

function scheduleBody(draft: Draft): { mode: ScheduleMode; cron?: string } {
  return draft.mode === "cron" ? { mode: "cron", cron: draft.cron } : { mode: "on-change" };
}

function configBody(draft: Draft): Record<string, unknown> {
  if (draft.adapter !== "google") return {};
  const g = draft.google;
  return {
    mailboxes: g.mailboxes
      .filter((m) => m.email.trim())
      .map((m) => ({
        email: m.email.trim(),
        ...(m.entity.trim() ? { entity: m.entity.trim() } : {}),
        ...(m.query.trim() ? { query: m.query.trim() } : {}),
      })),
    folders: g.folders.filter((f) => f.id.trim()).map((f) => ({ id: f.id.trim() })),
    spaces: g.spaces.filter((s) => s.name.trim()).map((s) => ({ name: s.name.trim() })),
    ...(g.chatSubject.trim() ? { chatSubject: g.chatSubject.trim() } : {}),
  };
}

function Repeat<T>({
  items,
  setItems,
  blank,
  render,
  label,
  addLabel,
}: {
  items: T[];
  setItems: (items: T[]) => void;
  blank: () => T;
  render: (item: T, set: (part: Partial<T>) => void) => React.ReactNode;
  label: string;
  addLabel: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      {items.map((item, i) => (
        <div key={i} className="flex items-center gap-1.5">
          {render(item, (part) => setItems(items.map((it, j) => (j === i ? { ...it, ...part } : it))))}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${label} ${i + 1}`}
            onClick={() => setItems(items.filter((_, j) => j !== i))}
          >
            ✕
          </Button>
        </div>
      ))}
      <Button variant="outline" size="sm" className="self-start" onClick={() => setItems([...items, blank()])}>
        {addLabel}
      </Button>
    </div>
  );
}

function ScheduleFields({ draft, setDraft }: { draft: Draft; setDraft: (d: Draft) => void }) {
  return (
    <div className="flex items-center gap-2">
      <select
        aria-label="Schedule"
        className="h-8 rounded-md border border-input bg-transparent px-2 text-[13px]"
        value={draft.mode}
        onChange={(e) => setDraft({ ...draft, mode: e.target.value as ScheduleMode })}
      >
        <option value="on-change">on-change (every tick)</option>
        <option value="cron">cron</option>
      </select>
      {draft.mode === "cron" && (
        <Input
          aria-label="Cron expression"
          placeholder="0 9 * * 1-5"
          value={draft.cron}
          onChange={(e) => setDraft({ ...draft, cron: e.target.value })}
        />
      )}
    </div>
  );
}

function ConfigFields({ draft, setDraft }: { draft: Draft; setDraft: (d: Draft) => void }) {
  if (draft.adapter !== "google") {
    return <p className="text-[13px] text-muted-foreground">This adapter needs no scope config.</p>;
  }
  const g = draft.google;
  const patch = (part: Partial<GoogleDraft>) => setDraft({ ...draft, google: { ...g, ...part } });
  return (
    <div className="flex flex-col gap-3">
      <Repeat
        label="Mailboxes"
        addLabel="Add mailbox"
        items={g.mailboxes}
        setItems={(mailboxes) => patch({ mailboxes })}
        blank={() => ({ email: "", entity: "", query: "" })}
        render={(m, set) => (
          <>
            <Input aria-label="Mailbox email" placeholder="someone@zosma.ai" value={m.email} onChange={(e) => set({ email: e.target.value })} />
            <Input aria-label="Mailbox entity" placeholder="entity (default: source)" value={m.entity} onChange={(e) => set({ entity: e.target.value })} />
            <Input aria-label="Mailbox query" placeholder="query filter (optional)" value={m.query} onChange={(e) => set({ query: e.target.value })} />
          </>
        )}
      />
      <Repeat
        label="Drive folders"
        addLabel="Add folder"
        items={g.folders}
        setItems={(folders) => patch({ folders })}
        blank={() => ({ id: "" })}
        render={(f, set) => <Input aria-label="Folder id" placeholder="folder id" value={f.id} onChange={(e) => set({ id: e.target.value })} />}
      />
      <Repeat
        label="Chat spaces"
        addLabel="Add space"
        items={g.spaces}
        setItems={(spaces) => patch({ spaces })}
        blank={() => ({ name: "" })}
        render={(s, set) => <Input aria-label="Space name" placeholder="spaces/xxxxxxxx" value={s.name} onChange={(e) => set({ name: e.target.value })} />}
      />
      <Field>
        <FieldLabel>Chat subject (DWD impersonation, optional)</FieldLabel>
        <Input value={g.chatSubject} placeholder="user@zosma.ai" onChange={(e) => patch({ chatSubject: e.target.value })} />
      </Field>
    </div>
  );
}

export function SourcesAdmin({ initial }: { initial: SourceRow[] }) {
  const [sources, setSources] = useState(initial);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(null));
  const [enabled, setEnabled] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft>(() => draftFrom(null));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [secretName, setSecretName] = useState("");
  const [secretValue, setSecretValue] = useState("");

  async function run(url: string, method: string, body: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const parsed = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(parsed.error ?? `${method} failed: ${response.status}`);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function refresh(): Promise<void> {
    const response = await fetch("/api/sources");
    if (response.ok) {
      const body = (await response.json()) as { sources: SourceRow[] };
      setSources(body.sources);
    }
  }

  async function toggle(row: SourceRow): Promise<void> {
    await run(`/api/sources/${row.id}`, "PATCH", { enabled: !row.enabled });
    await refresh();
  }

  async function add(): Promise<void> {
    const body: Record<string, unknown> = {
      adapter: draft.adapter,
      entity: draft.entity,
      config: configBody(draft),
      schedule: scheduleBody(draft),
      enabled,
    };
    if (draft.secret.trim()) body.secret = draft.secret.trim();
    if (await run("/api/sources", "POST", body)) {
      setDraft(draftFrom(null));
      setEnabled(false);
    }
    await refresh();
  }

  async function saveEdit(row: SourceRow): Promise<void> {
    const body: Record<string, unknown> = {
      config: configBody(editDraft),
      schedule: scheduleBody(editDraft),
    };
    // Empty secret field clears the name; unchanged field keeps it.
    body.secret = editDraft.secret.trim() === (row.secret ?? "") ? undefined : editDraft.secret.trim() || null;
    if (await run(`/api/sources/${row.id}`, "PATCH", body)) setEditing(null);
    await refresh();
  }

  async function storeSecret(): Promise<void> {
    if (await run("/api/secrets", "POST", { name: secretName.trim(), value: secretValue })) {
      setSecretName("");
      setSecretValue("");
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Adapter</TableHead>
            <TableHead>Entity</TableHead>
            <TableHead>Enabled</TableHead>
            <TableHead>Schedule</TableHead>
            <TableHead>Secret</TableHead>
            <TableHead>Last run</TableHead>
            <TableHead aria-label="Actions" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {sources.length === 0 && (
            <TableRow>
              <TableCell colSpan={7} className="text-muted-foreground">
                No sources configured — add one below (or via the CLI).
              </TableCell>
            </TableRow>
          )}
          {sources.map((row) => (
            <TableRow key={row.id}>
              <TableCell>{row.adapter}</TableCell>
              <TableCell>{row.entity}</TableCell>
              <TableCell>
                <Button variant={row.enabled ? "secondary" : "outline"} size="sm" disabled={busy} onClick={() => toggle(row)}>
                  {row.enabled ? "Enabled" : "Disabled"}
                </Button>
              </TableCell>
              <TableCell>
                {row.schedule.mode === "cron" ? `cron: ${row.schedule.cron}` : "on-change"}
              </TableCell>
              <TableCell className="font-mono text-[12px]">{row.secret ?? "—"}</TableCell>
              <TableCell>
                <span className="text-[12px]">{row.last_run_at ? new Date(row.last_run_at).toLocaleString() : "—"}</span>
                {row.last_error && <p className="text-[11px] text-destructive">{row.last_error}</p>}
              </TableCell>
              <TableCell>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setEditing(editing === row.id ? null : row.id);
                    setEditDraft(draftFrom(row));
                  }}
                >
                  {editing === row.id ? "Close" : "Edit"}
                </Button>
              </TableCell>
            </TableRow>
          ))}
          {sources
            .filter((row) => row.id === editing)
            .map((row) => (
              <TableRow key={`${row.id}-edit`}>
                <TableCell colSpan={7}>
                  <div className="flex flex-col gap-3 py-2">
                    <div className="flex items-center gap-3">
                      <ScheduleFields draft={editDraft} setDraft={setEditDraft} />
                      <Field>
                        <FieldLabel>Secret name</FieldLabel>
                        <Input value={editDraft.secret} onChange={(e) => setEditDraft({ ...editDraft, secret: e.target.value })} />
                      </Field>
                    </div>
                    <ConfigFields draft={editDraft} setDraft={setEditDraft} />
                    <div className="flex gap-2">
                      <Button disabled={busy} onClick={() => saveEdit(row)}>
                        Save
                      </Button>
                      <Button variant="outline" disabled={busy} onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>

      <section className="flex flex-col gap-3">
        <h2 className="font-display text-[18px]">Add a source</h2>
        <div className="flex items-center gap-3">
          <Field>
            <FieldLabel>Adapter</FieldLabel>
            <select
              aria-label="Adapter"
              className="h-8 rounded-md border border-input bg-transparent px-2 text-[13px]"
              value={draft.adapter}
              onChange={(e) => setDraft({ ...draft, adapter: e.target.value })}
            >
              <option value="google">google</option>
              <option value="sessions">sessions</option>
            </select>
          </Field>
          <Field>
            <FieldLabel>Entity</FieldLabel>
            <Input value={draft.entity} placeholder="who this source belongs to" onChange={(e) => setDraft({ ...draft, entity: e.target.value })} />
          </Field>
          <Field>
            <FieldLabel>Secret name (optional)</FieldLabel>
            <Input value={draft.secret} placeholder="google-sa" onChange={(e) => setDraft({ ...draft, secret: e.target.value })} />
          </Field>
          <ScheduleFields draft={draft} setDraft={setDraft} />
        </div>
        <ConfigFields draft={draft} setDraft={setDraft} />
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Enable immediately
          </label>
          <Button disabled={busy} onClick={add}>
            Add source
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-display text-[18px]">Store a secret (D0)</h2>
        <p className="text-[13px] text-muted-foreground">
          Encrypted at rest (AES-256-GCM) under the server master key. Reference the name above when adding a source.
          Google service-account keys are validated on store.
        </p>
        <div className="flex items-start gap-3">
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input value={secretName} placeholder="google-sa" onChange={(e) => setSecretName(e.target.value)} />
          </Field>
          <Field className="flex-1">
            <FieldLabel>Value</FieldLabel>
            <textarea
              aria-label="Secret value"
              className="min-h-16 w-full rounded-md border border-input bg-transparent p-2 font-mono text-[12px]"
              value={secretValue}
              onChange={(e) => setSecretValue(e.target.value)}
            />
          </Field>
          <Button disabled={busy || !secretName.trim() || !secretValue.trim()} onClick={storeSecret}>
            Store
          </Button>
        </div>
      </section>

      {error && <p className="text-[13px] text-destructive">{error}</p>}
    </div>
  );
}
