"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface BackupRow {
  backup_name: string;
  time?: string;
}

interface Payload {
  schedule: string | null;
  retention: number | null;
  destinationSet: boolean | null;
  backups: BackupRow[] | null;
  backupsError: string | null;
}

export function BackupAdmin() {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [schedule, setSchedule] = useState("");
  const [retention, setRetention] = useState("");
  const [destination, setDestination] = useState("");
  const [restoreTarget, setRestoreTarget] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const applyPayload = useCallback((body: Payload) => {
    setPayload(body);
    setSchedule(body.schedule ?? "");
    setRetention(body.retention === null ? "" : String(body.retention));
  }, []);

  const reload = useCallback(async () => {
    const response = await fetch("/api/backup");
    const body = (await response.json()) as Payload & { error?: string };
    if (!response.ok) throw new Error(body.error ?? `load failed: ${response.status}`);
    applyPayload(body);
  }, [applyPayload]);

  // settings-form.tsx shape: setState only inside .then, never synchronously
  // in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    fetch("/api/backup")
      .then(async (response) => {
        const body = (await response.json()) as Payload & { error?: string };
        if (!response.ok) throw new Error(body.error ?? `load failed: ${response.status}`);
        applyPayload(body);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, [applyPayload]);

  async function call(method: "PUT" | "POST", path: string, body?: unknown): Promise<void> {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const response = await fetch(path, {
        method,
        ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? `${method} ${path} failed: ${response.status}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      throw cause;
    } finally {
      setBusy(false);
    }
  }

  async function save(): Promise<void> {
    const ret = retention.trim();
    if (ret !== "" && !/^\d+$/.test(ret)) {
      setError("Retention must be a whole number");
      return;
    }
    try {
      const patch: Record<string, unknown> = {
        schedule: schedule.trim() === "" ? null : schedule.trim(),
        retention: ret === "" ? null : Number(ret),
      };
      if (destination.trim()) patch.destination = destination.trim();
      await call("PUT", "/api/backup", patch);
      setDestination("");
      setNote("Saved — the sidecar re-reads settings each tick; the next matching minute fires.");
      await reload();
    } catch {
      /* surfaced by call */
    }
  }

  async function backupNow(): Promise<void> {
    try {
      await call("POST", "/api/backup");
      setNote("Backup pushed.");
      await reload();
    } catch {
      /* surfaced by call */
    }
  }

  async function stageRestore(): Promise<void> {
    if (!restoreTarget) {
      setError("Pick a restore target time first");
      return;
    }
    try {
      await call("POST", "/api/backup/restore", { recoveryTargetTime: new Date(restoreTarget).toISOString() });
      setNote("Restore staged. Start the instance manually: docker compose up -d db-restore — then follow the cutover runbook.");
    } catch {
      /* surfaced by call */
    }
  }

  if (!payload) {
    if (error) return <p className="text-[13px] text-destructive">{error}</p>;
    return <p className="text-[13px] text-muted-foreground">Loading backup settings…</p>;
  }

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <Field>
        <FieldLabel>Schedule (5-field cron, blank = off — e.g. 0 4 * * *)</FieldLabel>
        <Input value={schedule} placeholder="off" onChange={(e) => setSchedule(e.target.value)} />
      </Field>
      <Field>
        <FieldLabel>Retain (full backups, blank = env default 7)</FieldLabel>
        <Input value={retention} inputMode="numeric" onChange={(e) => setRetention(e.target.value)} />
      </Field>
      <Field>
        <FieldLabel>
          Destination — {payload.destinationSet === null ? "unknown (secrets key unset)" : payload.destinationSet ? "stored (write to replace)" : "not set"}
        </FieldLabel>
        <Input
          value={destination}
          placeholder='{"type":"file","prefix":"/backups/kosha"}'
          onChange={(e) => setDestination(e.target.value)}
        />
      </Field>
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => void save()}>Save</Button>
        <Button variant="outline" disabled={busy} onClick={() => void backupNow()}>Back up now</Button>
      </div>

      <div className="flex flex-col gap-2">
        <FieldLabel>Backups{payload.backupsError ? ` — ${payload.backupsError}` : ""}</FieldLabel>
        {payload.backups && payload.backups.length > 0 ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Time</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payload.backups.map((b) => (
                <TableRow key={b.backup_name}>
                  <TableCell className="font-mono text-[12px]">{b.backup_name}</TableCell>
                  <TableCell>{b.time ?? ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-[13px] text-muted-foreground">{payload.backupsError ?? "No backups yet."}</p>
        )}
      </div>

      <Field>
        <FieldLabel>Restore to any point (target time, local)</FieldLabel>
        <div className="flex items-center gap-2">
          <Input type="datetime-local" value={restoreTarget} onChange={(e) => setRestoreTarget(e.target.value)} />
          <Button variant="outline" disabled={busy} onClick={() => void stageRestore()}>Stage restore</Button>
        </div>
        <p className="text-[12px] text-muted-foreground">
          Stages a separate db-restore instance — never the live database. Starting it and cutover are manual
          runbook steps (docs/backup.md §Cutover).
        </p>
      </Field>

      {error && <p className="text-[13px] text-destructive">{error}</p>}
      {note && <p className="text-[13px] text-muted-foreground">{note}</p>}
    </div>
  );
}