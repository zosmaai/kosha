"use client";

import { useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Textarea } from "@ui-sdk/react/textarea";
import { createToaster, Toast, ToastDescription, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { MemoryHit } from "@kosha/types";

const CATEGORIES = ["fact", "lesson", "howto"] as const;

const buttonClass =
  "inline-flex h-9 items-center justify-center rounded-md bg-primary px-3.5 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50";

export function MemoryForm({ q, admin = false }: { q: string; admin?: boolean }) {
  const [toaster] = useState(() => createToaster());
  const [query, setQuery] = useState(q);
  const [category, setCategory] = useState<string>("fact");
  // Recall filters by one category; a new memory can be filed under another.
  const [saveCategory, setSaveCategory] = useState<string>("fact");
  const [content, setContent] = useState("");
  const [results, setResults] = useState<MemoryHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function search() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/recall?q=${encodeURIComponent(query)}&category=${category}`);
      const body = (await response.json()) as { results?: MemoryHit[]; error?: string };
      if (!response.ok) throw new Error(body.error ?? `search failed: ${response.status}`);
      setResults(body.results ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/remember", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ category: saveCategory, content, provenance: { machine: "web" } }),
      });
      const body = (await response.json()) as { error?: string; action?: string; probability?: number };
      if (!response.ok) throw new Error(body.error ?? `save failed: ${response.status}`);
      if (body.action === "rejected") {
        // Keep the text so it can be rephrased (review 7).
        toaster("Memory not stored", {
          description: `Validation scored it ${(body.probability ?? 0).toFixed(2)} — too transient for the kosha`,
        });
      } else {
        setContent("");
        toaster("Memory saved", { description: `${saveCategory} stored for ${content.slice(0, 40)}` });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function redactMemory(id: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/memories/${id}/redact`, { method: "POST" });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `redact failed: ${response.status}`);
      setResults((rows) => rows.filter((row) => row.id !== id));
      toaster("Memory redacted", {
        description: "Superseded with a [redacted] tombstone — the original stays in the DB until retention expires.",
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
      <div className="flex flex-col gap-4">
        <Card className="gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle className="text-[10px] font-medium tracking-[0.18em] text-muted-foreground uppercase">
              Recall
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 px-4">
            <Field>
              <FieldLabel className="text-xs text-muted-foreground">Question</FieldLabel>
              <Input
                value={query}
                onValueChange={setQuery}
                placeholder="What do we know about…"
                className="h-9 w-full rounded-md border-input bg-background px-3 text-sm"
              />
            </Field>
            <Field>
              <FieldLabel className="text-xs text-muted-foreground">Category</FieldLabel>
              <Select value={category} onValueChange={(value) => setCategory(String(value ?? "fact"))}>
                <SelectTrigger className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Button className={`${buttonClass} w-full`} disabled={busy || !query.trim()} onClick={search}>
              {busy ? "Searching…" : "Search memory"}
            </Button>
          </CardContent>
        </Card>

        <Card className="gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle className="text-[10px] font-medium tracking-[0.18em] text-muted-foreground uppercase">
              New memory
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 px-4">
            <Field>
              <FieldLabel className="text-xs text-muted-foreground">One durable fact, lesson or how-to</FieldLabel>
              <Textarea
                value={content}
                onValueChange={setContent}
                rows={5}
                placeholder="State it once, plainly, without the story around it."
                className="w-full rounded-md border-input bg-background p-3 text-sm"
              />
            </Field>
            <Field>
              <FieldLabel className="text-xs text-muted-foreground">File as</FieldLabel>
              <Select value={saveCategory} onValueChange={(value) => setSaveCategory(String(value ?? "fact"))}>
                <SelectTrigger className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Button className={`${buttonClass} w-full`} disabled={busy || !content.trim()} onClick={save}>
              {busy ? "Saving…" : "Save to memory"}
            </Button>
            {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
          </CardContent>
        </Card>
      </div>

      <Card className="gap-0 py-0">
        <CardHeader className="flex items-center justify-between border-b px-4 py-3">
          <CardTitle className="text-[10px] font-medium tracking-[0.18em] text-muted-foreground uppercase">
            Results
          </CardTitle>
          <span className="text-[11px] text-muted-foreground">
            {results.length === 0 ? "no search yet" : `${results.length} matches`}
          </span>
        </CardHeader>
        <CardContent className="px-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Category</TableHead>
                <TableHead>Entity</TableHead>
                <TableHead className="pr-4">Content</TableHead>
                {admin ? <TableHead className="pr-4">Actions</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {results.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={admin ? 4 : 3} className="py-16 text-center text-sm text-muted-foreground">
                    Ask a question on the left and the closest memories appear here.
                  </TableCell>
                </TableRow>
              ) : (
                results.map((hit) => (
                  <TableRow key={hit.id}>
                    <TableCell className="pl-4">
                      <Badge variant="outline" className="h-6 rounded-full px-2.5 text-[10px]">
                        {hit.category}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{hit.entity}</TableCell>
                    <TableCell className="pr-4">{hit.content}</TableCell>
                    {admin ? (
                      <TableCell className="pr-4">
                        <Button
                          className="h-7 rounded-md border px-2 text-[11px]"
                          disabled={busy}
                          onClick={() => void redactMemory(hit.id)}
                        >
                          Redact
                        </Button>
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <ToastRegion toaster={toaster}>
        {() => (
          <Toast>
            <div data-slot="stack">
              <ToastTitle />
              <ToastDescription />
            </div>
          </Toast>
        )}
      </ToastRegion>
    </div>
  );
}
