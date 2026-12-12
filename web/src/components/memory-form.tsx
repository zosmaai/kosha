"use client";

import { useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Textarea } from "@ui-sdk/react/textarea";
import { createToaster, Toast, ToastDescription, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { MemoryHit } from "@kosha/types";

const CATEGORIES = ["fact", "lesson", "howto"] as const;

export function MemoryForm({ q }: { q: string }) {
  const [toaster] = useState(() => createToaster());
  const [query, setQuery] = useState(q);
  const [category, setCategory] = useState<string>("fact");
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
        body: JSON.stringify({ category, content, provenance: { machine: "web" } }),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `save failed: ${response.status}`);
      setContent("");
      toaster("Memory saved", { description: `${category} stored for ${content.slice(0, 40)}` });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-end gap-2">
        <Field className="flex-1">
          <FieldLabel>Search</FieldLabel>
          <Input value={query} onValueChange={setQuery} placeholder="What do you want to recall?" />
        </Field>
        <Button disabled={busy || !query.trim()} onClick={search}>
          Search
        </Button>
      </div>
      <Field>
        <FieldLabel>Category</FieldLabel>
        <Select value={category} onValueChange={(value) => setCategory(String(value ?? "fact"))}>
          <SelectTrigger>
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
      <Field>
        <FieldLabel>New memory</FieldLabel>
        <Textarea value={content} onValueChange={setContent} placeholder="One durable fact, lesson or how-to." />
      </Field>
      <div className="flex gap-2">
        <Button disabled={busy || !content.trim()} onClick={save}>
          Save memory
        </Button>
      </div>
      {error ? <p className="text-sm text-red-500">{error}</p> : null}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Category</TableHead>
            <TableHead>Entity</TableHead>
            <TableHead>Content</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {results.map((hit) => (
            <TableRow key={hit.id}>
              <TableCell>{hit.category}</TableCell>
              <TableCell>{hit.entity}</TableCell>
              <TableCell>{hit.content}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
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