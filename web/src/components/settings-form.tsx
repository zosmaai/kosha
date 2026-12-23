"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import type { RuntimeSettings } from "@kosha/settings";

interface Defaults {
  recallMinScore: number;
  recallFusionWeights: [number, number];
  recallRerank: boolean | null;
  decisionEndpoint: string;
  accessControl: boolean;
}

interface Form {
  minScore: string;
  weightsVector: string;
  weightsFts: string;
  rerank: "default" | "on" | "off";
  judgeEndpoint: string;
  access: "default" | "on";
}

export function SettingsForm() {
  const [defaults, setDefaults] = useState<Defaults | null>(null);
  const [form, setForm] = useState<Form>({ minScore: "", weightsVector: "", weightsFts: "", rerank: "default", judgeEndpoint: "", access: "default" });
  const [loadedAccess, setLoadedAccess] = useState<Form["access"]>("default");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/settings")
      .then(async (response) => {
        const body = (await response.json()) as { defaults?: Defaults; error?: string; settings?: RuntimeSettings };
        if (!response.ok) throw new Error(body.error ?? `load failed: ${response.status}`);
        setDefaults(body.defaults!);
        setForm({
          minScore: String(body.settings?.recallMinScore ?? body.defaults!.recallMinScore),
          weightsVector: String(body.settings?.recallFusionWeights?.[0] ?? body.defaults!.recallFusionWeights[0]),
          weightsFts: String(body.settings?.recallFusionWeights?.[1] ?? body.defaults!.recallFusionWeights[1]),
          rerank: body.settings?.recallRerank === true ? "on" : body.settings?.recallRerank === false ? "off" : "default",
          judgeEndpoint: body.settings?.decisionEndpoint ?? body.defaults!.decisionEndpoint,
          access: body.settings?.accessControl === true ? "on" : "default",
        });
        setLoadedAccess(body.settings?.accessControl === true ? "on" : "default");
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, []);

  async function save(): Promise<void> {
    if (!defaults) return;
    // NaN must not map to null: the server reads null as "revert to env" and would silently drop the DB override.
    const minRaw = form.minScore.trim();
    if (minRaw !== "" && !Number.isFinite(Number(minRaw))) {
      setError("Recall minimum score must be a number");
      return;
    }
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const patch: Record<string, unknown> = {};
      const min = form.minScore.trim() === "" ? null : Number(form.minScore);
      patch.recallMinScore = min === null || min === defaults.recallMinScore ? null : min;
      const vector = form.weightsVector.trim() === "" ? null : Number(form.weightsVector);
      const fts = form.weightsFts.trim() === "" ? null : Number(form.weightsFts);
      patch.recallFusionWeights =
        vector === null || fts === null || (vector === defaults.recallFusionWeights[0] && fts === defaults.recallFusionWeights[1])
          ? null
          : [vector, fts];
      patch.recallRerank = form.rerank === "default" ? null : form.rerank === "on";
      patch.decisionEndpoint = form.judgeEndpoint.trim() === defaults.decisionEndpoint ? null : form.judgeEndpoint.trim();
      // Only send accessControl when the toggle changed: an unchanged save
      // (even changing only recallMinScore) must not trip the strict-admin gate.
      if (form.access !== loadedAccess) patch.accessControl = form.access === "default" ? null : true;
      const response = await fetch("/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `save failed: ${response.status}`);
      setNote("Saved — effective immediately.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  if (!defaults) {
    // A failed GET leaves defaults null forever — surface the error instead of "Loading settings…".
    if (error) return <p className="text-[13px] text-destructive">{error}</p>;
    return <p className="text-[13px] text-muted-foreground">Loading settings…</p>;
  }

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <Field>
        <FieldLabel>Recall minimum score (0–4, default {defaults.recallMinScore})</FieldLabel>
        <Input
          value={form.minScore}
          inputMode="numeric"
          placeholder={String(defaults.recallMinScore)}
          onChange={(e) => setForm({ ...form, minScore: e.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel>Recall fusion weights — vector, fts (default {defaults.recallFusionWeights.join(",")})</FieldLabel>
        <div className="flex items-center gap-2">
          <Input value={form.weightsVector} inputMode="decimal" onChange={(e) => setForm({ ...form, weightsVector: e.target.value })} />
          <Input value={form.weightsFts} inputMode="decimal" onChange={(e) => setForm({ ...form, weightsFts: e.target.value })} />
        </div>
      </Field>
      <Field>
        <FieldLabel>Rerank (inert when the judge endpoint is off)</FieldLabel>
        <select
          aria-label="Rerank"
          className="h-8 rounded-md border border-input bg-transparent px-2 text-[13px]"
          value={form.rerank}
          onChange={(e) => setForm({ ...form, rerank: e.target.value as Form["rerank"] })}
        >
          <option value="default">default (env)</option>
          <option value="on">on</option>
          <option value="off">off</option>
        </select>
      </Field>
      <Field>
        <FieldLabel>Entity read governance (requires KOSHA_ADMIN_EMAILS to toggle)</FieldLabel>
        <select
          aria-label="Entity read governance"
          className="h-8 rounded-md border border-input bg-transparent px-2 text-[13px]"
          value={form.access}
          onChange={(e) => setForm({ ...form, access: e.target.value as Form["access"] })}
        >
          <option value="default">off (default)</option>
          <option value="on">on</option>
        </select>
      </Field>
      <Field>
        <FieldLabel>Judge (decision) endpoint{defaults.decisionEndpoint ? ` — env: ${defaults.decisionEndpoint}` : " — env: off"}</FieldLabel>
        <Input value={form.judgeEndpoint} placeholder={defaults.decisionEndpoint || "http://<host>:5040/v1"} onChange={(e) => setForm({ ...form, judgeEndpoint: e.target.value })} />
      </Field>
      <div className="flex items-center gap-3">
        <Button disabled={busy} onClick={save}>
          Save
        </Button>
        {note && <span className="text-[13px] text-muted-foreground">{note}</span>}
      </div>
      {error && <p className="text-[13px] text-destructive">{error}</p>}
    </div>
  );
}
