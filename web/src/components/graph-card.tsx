"use client";

import { useState } from "react";
import { GraphCanvas } from "@/components/graph-canvas";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export type MapRow = {
  id: string;
  category: string;
  content: string;
  date: string;
  model: string | null;
  session: string | null;
};

export type MapTotals = Record<string, number>;

const COLUMNS = ["fact", "lesson", "howto"] as const;

export function GraphCard({
  mix,
  rows,
  totals,
}: {
  mix: { key: string; label: string; color: string }[];
  rows: MapRow[];
  totals: MapTotals;
}) {
  const [view, setView] = useState<"orbit" | "map">("orbit");
  const [picked, setPicked] = useState<string | null>(null);

  const selected = rows.find((row) => row.id === picked) ?? null;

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
                aria-pressed={view === mode}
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
              const column = rows.filter((row) => row.category === category);
              const label = mix.find((m) => m.key === category);
              return (
                <div key={category} className="flex flex-col">
                  <div className="flex items-baseline justify-between px-4 py-2.5">
                    <span className="flex items-center gap-1.5 text-[10px] tracking-[0.16em] text-muted-foreground/80 uppercase">
                      <span className={`size-1.5 rounded-full ${label?.color ?? ""}`} />
                      {label?.label ?? category}
                    </span>
                    <span className="font-mono text-[10px] tabular-nums text-muted-foreground/60">
                      {(totals[category] ?? 0).toLocaleString("en")}
                    </span>
                  </div>
                  <div className="flex max-h-[42vh] flex-col gap-1.5 overflow-y-auto px-3 pb-3">
                    {column.length === 0 ? (
                      <p className="px-1 py-6 text-center text-[11px] text-muted-foreground/60">nothing here yet</p>
                    ) : (
                      column.map((row) => (
                        <button
                          key={row.id}
                          type="button"
                          onClick={() => setPicked(row.id)}
                          aria-pressed={picked === row.id}
                          className={`rounded-md border px-2.5 py-2 text-left transition-colors ${
                            picked === row.id
                              ? "border-primary/40 bg-primary/10"
                              : "border-border/70 bg-card hover:border-border hover:bg-muted/40"
                          }`}
                        >
                          <p className="line-clamp-2 text-[11.5px] leading-snug text-foreground/90">{row.content}</p>
                          <p className="mt-1 truncate font-mono text-[9.5px] text-muted-foreground/50">{row.date}</p>
                        </button>
                      ))
                    )}
                  </div>
                  {column.length > 0 && (totals[category] ?? 0) > column.length ? (
                    <p className="border-t border-border px-4 py-1.5 text-[9.5px] text-muted-foreground/50">
                      newest {column.length.toLocaleString("en")} of {(totals[category] ?? 0).toLocaleString("en")}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="border-t border-border px-4 py-3" aria-live="polite">
            {selected ? (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="h-5 rounded-full px-2 text-[9.5px]">
                    {selected.category}
                  </Badge>
                  <span className="truncate font-mono text-[10px] text-muted-foreground/60">
                    {selected.date}
                    {selected.model ? ` · ${selected.model}` : ""}
                    {selected.session ? ` · ${selected.session}` : ""}
                  </span>
                </div>
                <p className="text-[12.5px] leading-relaxed break-words whitespace-pre-wrap text-foreground/90">
                  {selected.content}
                </p>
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
