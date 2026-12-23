"use client";

import { useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface UserRow {
  id: string;
  name: string;
  email: string;
  entity: string;
  bio?: string | null;
  visibility?: string | null;
}

export function UsersAdmin({ initial, me, admin }: { initial: UserRow[]; me: string; admin?: boolean }) {
  const [users, setUsers] = useState(initial);
  const [form, setForm] = useState({ email: "", name: "", entity: "" });
  const [bioDraft, setBioDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function add() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(form),
      });
      const body = (await response.json()) as { user?: UserRow; error?: string };
      if (!response.ok) throw new Error(body.error ?? `add failed: ${response.status}`);
      if (body.user) setUsers((prev) => [...prev, body.user as UserRow]);
      setForm({ email: "", name: "", entity: "" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function saveBio(user: UserRow) {
    const bio = bioDraft[user.id] ?? user.bio ?? "";
    if (bio === (user.bio ?? "")) return; // unchanged: nothing to save
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/directory", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ entity: user.entity, bio }),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `bio save failed: ${response.status}`);
      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, bio } : u)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function setVisibility(user: UserRow, visibility: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/directory", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ entity: user.entity, visibility }),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `visibility save failed: ${response.status}`);
      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, visibility } : u)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/users/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok) {
        const body = (await response.json()) as { error?: string };
        throw new Error(body.error ?? `remove failed: ${response.status}`);
      }
      setUsers((prev) => prev.filter((user) => user.id !== id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-2 md:grid-cols-3">
        <Field>
          <FieldLabel>Email</FieldLabel>
          <Input value={form.email} onValueChange={(value) => setForm({ ...form, email: String(value ?? "") })} />
        </Field>
        <Field>
          <FieldLabel>Name</FieldLabel>
          <Input value={form.name} onValueChange={(value) => setForm({ ...form, name: String(value ?? "") })} />
        </Field>
        <Field>
          <FieldLabel>Entity</FieldLabel>
          <Input value={form.entity} onValueChange={(value) => setForm({ ...form, entity: String(value ?? "") })} />
        </Field>
      </div>
      <div>
        <Button disabled={busy || !form.email.trim() || !form.name.trim() || !form.entity.trim()} onClick={add}>
          Add person
        </Button>
      </div>
      {error ? <p className="text-sm text-red-500">{error}</p> : null}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Email</TableHead>
            <TableHead>Entity</TableHead>
            <TableHead>Bio</TableHead>
            {admin ? <TableHead>Access</TableHead> : null}
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {users.map((user) => (
            <TableRow key={user.id}>
              <TableCell>{user.name}</TableCell>
              <TableCell>{user.email}</TableCell>
              <TableCell>{user.entity}</TableCell>
              <TableCell>
                <Input
                  defaultValue={user.bio ?? ""}
                  onValueChange={(value) => setBioDraft((prev) => ({ ...prev, [user.id]: String(value ?? "") }))}
                  onBlur={() => saveBio(user)}
                />
              </TableCell>
              {admin ? (
                <TableCell>
                  <select
                    aria-label={`Access for ${user.name}`}
                    className="h-8 rounded-md border border-input bg-transparent px-2 text-[13px]"
                    value={user.visibility ?? "public"}
                    disabled={busy}
                    onChange={(e) => setVisibility(user, e.target.value)}
                  >
                    <option value="public">public</option>
                    <option value="restricted">restricted</option>
                  </select>
                </TableCell>
              ) : null}
              <TableCell>
                <Button disabled={busy || user.id === me} onClick={() => remove(user.id)}>
                  {user.id === me ? "You" : "Remove"}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}