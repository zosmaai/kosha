"use client";

import { useEffect, useMemo, useState } from "react";
import { GraphCanvas } from "@/components/graph-canvas";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type Memory = {
  id: string;
  category: "fact" | "lesson" | "howto";
  content: string;
  status: string;
  created_at: string;
  machine?: string | null;
  model?: string | null;
  session_id?: string | null;
};

type Mix = { key: string; label: string; color: string }[];

const COLUMNS = ["fact", "lesson", "howto"] as const;
const PER_COLUMN = 80;

const shortDate = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" });

export function GraphCard({ mix }: { mix: Mix }) {
  const [view, setView] = useState<"orbit" | "map">("orbit");
  const [memories, setMemories] = useState<Memory[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    if (view !== "map" || memories) return;
    let alive = true;
    fetch("/api/graph")
      .then((r) => r.json())
      .then((data: { memories?: Memory[] }) => {
        if (!alive) return;
        setMemories(
          (data.memories ?? [])
            .filter((m) => m.status === "active")
            .sort((a, b) => b.created_at.localeCompare(a.created_at)),
        );
      })
      .catch(() => alive && setMemories([]));
    return () => {
      alive = false;
    };
  }, [view, memories]);

  const byCategory = useMemo(() => {
    const groups: Record<string, Memory[]> = { fact: [], lesson: [], howto: [] };
    for (const memory of memories ?? []) groups[memory.category]?.push(memory);
    return groups;
  }, [memories]);

  const selected = memories?.find((m) => m.id === picked) ?? null;

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="flex items-center justify-between border-b border-border px-4 py-2.5">
        <CardTitle className="text-[9px] font-medium tracking-[0.2em] text-muted-foreground/80 uppercase">
          Memory graph
        </CardTitle>
        <div className="flex items-center gap-3">
          <span className="hidden text-[10px] text-muted-foreground/60 sm:inline">
            {view === "orbit" ? "drag to orbit · scroll to zoom" : "click a card to read it"}
          </span>
          <div className="flex rounded-full border border-border p-0.5">
            {(["orbit", "map"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setView(mode)}
                className={`rounded-full px-2.5 py-0.5 text-[10px] tracking-wide capitalize transition-colors ${
                  view === mode ? "bg-primary/15 text-primary" : "text-muted-foreground/70 hover:text-foreground"
                }`}
              >
                {mode === "orbit" ? "Orbit" : "Map"}
              </button>
            ))}
          </div>
        </div>
      </CardHeader>

      {view === "orbit" ? (
        <CardContent className="relative h-[min(58vh,560px)] bg-[#0b0b0a] px-0">
          <GraphCanvas />
          <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-center gap-1.5">
            {mix.map((item) => (
              <span
                key={item.key}
                className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/40 px-2 py-0.5 text-[10px] text-white/70 backdrop-blur"
              >
                <span className={`size-1.5 rounded-full ${item.color}`} />
                {item.label}
              </span>
            ))}
          </div>
        </CardContent>
      ) : (
        <CardContent className="px-0">
          <div className="grid grid-cols-1 divide-y divide-border md:grid-cols-3 md:divide-x md:divide-y-0">
            {COLUMNS.map((category) => {
              const rows = byCategory[category] ?? [];
              return (
                <div key={category} className="flex flex-col">
                  <div className="flex items-baseline justify-between px-4 py-2.5">
                    <span className="flex items-center gap-1.5 text-[10px] tracking-[0.16em] text-muted-foreground/80 uppercase">
                      <span className={`size-1.5 rounded-full ${mix.find((m) => m.key === category)?.color ?? ""}`} />
                      {mix.find((m) => m.key === category)?.label ?? category}
                    </span>
                    <span className="font-mono text-[10px] tabular-nums text-muted-foreground/60">
                      {memories ? rows.length.toLocaleString("en") : "…"}
                    </span>
                  </div>
                  <div className="flex max-h-[42vh] flex-col gap-1.5 overflow-y-auto px-3 pb-3">
                    {!memories ? (
                      <p className="px-1 py-6 text-center text-[11px] text-muted-foreground/60">loading…</p>
                    ) : rows.length === 0 ? (
                      <p className="px-1 py-6 text-center text-[11px] text-muted-foreground/60">nothing here yet</p>
                    ) : (
                      rows.slice(0, PER_COLUMN).map((memory) => (
                        <button
                          key={memory.id}
                          type="button"
                          onClick={() => setPicked(memory.id)}
                          className={`rounded-md border px-2.5 py-2 text-left transition-colors ${
                            picked === memory.id
                              ? "border-primary/40 bg-primary/10"
                              : "border-border/70 bg-card hover:border-border hover:bg-muted/40"
                          }`}
                        >
                          <p className="line-clamp-2 text-[11.5px] leading-snug text-foreground/90">{memory.content}</p>
                          <p className="mt-1 font-mono text-[9.5px] whitespace-nowrap text-muted-foreground/50">
                            {shortDate.format(new Date(memory.created_at))}
                            {memory.machine ? ` · ${memory.machine}` : ""}
                          </p>
                        </button>
                      ))
                    )}
                  </div>
                  {memories && rows.length > PER_COLUMN ? (
                    <p className="border-t border-border px-4 py-1.5 text-[9.5px] text-muted-foreground/50">
                      newest {PER_COLUMN} of {rows.length.toLocaleString("en")}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="border-t border-border px-4 py-3">
            {selected ? (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="h-5 rounded-full px-2 text-[9.5px]">
                    {selected.category}
                  </Badge>
                  <span className="font-mono text-[10px] text-muted-foreground/60">
                    {new Date(selected.created_at).toISOString().slice(0, 10)}
                    {selected.model ? ` · ${selected.model}` : ""}
                    {selected.session_id ? ` · ${selected.session_id.slice(0, 8)}` : ""}
                  </span>
                </div>
                <p className="text-[12.5px] leading-relaxed text-foreground/90">{selected.content}</p>
              </div>
            ) : (
              <p className="text-[11px] text-muted-foreground/60">Pick a card to read the whole memory.</p>
            )}
          </div>
        </CardContent>
      )}
    </Card>
  );
}
