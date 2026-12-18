"use client";

import { useEffect, useMemo, useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { EntityFilter, type EntityStat } from "@/components/entity-filter";
import { GraphCanvas, type CanvasPick } from "@/components/graph-canvas";
import { MemoryDetail } from "@/components/memory-detail";
import { Card } from "@/components/ui/card";
import { buildGraphData, CATEGORY_COLORS, entityColors, type GraphEdge, type GraphMemory } from "@/lib/graph";

const CATEGORIES = [
  { key: "fact", label: "Facts" },
  { key: "lesson", label: "Lessons" },
  { key: "howto", label: "How-to" },
] as const;
const MAP_PER_COLUMN = 80;
const NO_MEMORIES: GraphMemory[] = [];

const chip = (on: boolean) =>
  `flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] transition-colors ${
    on ? "border-primary/40 bg-primary/10 text-foreground" : "border-border text-muted-foreground/70 hover:text-foreground"
  }`;

export function GraphCard({ entities }: { entities: EntityStat[] }) {
  const colors = useMemo(() => entityColors(entities), [entities]);
  const [selected, setSelected] = useState(() => entities.map((e) => e.id));
  const [categories, setCategories] = useState<string[]>(CATEGORIES.map((c) => c.key));
  const [activeOnly, setActiveOnly] = useState(true);
  const [view, setView] = useState<"orbit" | "map">("orbit");
  const [full, setFull] = useState(false);
  const [pick, setPick] = useState<CanvasPick>(null);
  const [loaded, setLoaded] = useState<{ key: string; memories: GraphMemory[]; edges: GraphEdge[]; failed: boolean } | null>(null);

  // Fetch whenever the entity set or the active filter changes; superseded rows are only loaded on demand.
  const none = selected.length === 0;
  const selectedKey = selected.length === entities.length ? "" : [...selected].sort().join(",");
  const key = `${selectedKey}|${activeOnly}`;
  const state = none ? "ready" : loaded?.key !== key ? "loading" : loaded.failed ? "error" : "ready";
  useEffect(() => {
    if (none) return;
    const abort = new AbortController();
    const params = new URLSearchParams({ active: activeOnly ? "1" : "0" });
    if (selectedKey) params.set("entities", selectedKey);
    fetch(`/api/graph?${params}`, { signal: abort.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`graph request failed: ${response.status}`);
        return response.json();
      })
      .then((body) => setLoaded({ key, memories: body.memories ?? [], edges: body.edges ?? [], failed: false }))
      .catch((cause) => {
        if (!abort.signal.aborted) {
          console.error(cause);
          setLoaded({ key, memories: [], edges: [], failed: true });
        }
      });
    return () => abort.abort();
  }, [key, selectedKey, activeOnly, none]);

  useEffect(() => {
    if (!full) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setFull(false);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [full]);

  const shownEntities = useMemo(() => entities.filter((e) => selected.includes(e.id)), [entities, selected]);
  // Rows from a previous selection stay until the new fetch lands, but never for a deselected entity (dangling links).
  const shown = useMemo(() => {
    const ids = new Set(selected);
    return (loaded?.memories ?? NO_MEMORIES).filter((m) => ids.has(m.entity_id));
  }, [loaded, selected]);
  const graph = useMemo(
    () => buildGraphData({ entities: shownEntities, memories: shown, edges: loaded?.edges ?? [], entityColors: colors }, { entity: "", categories, activeOnly }),
    [shownEntities, shown, loaded, colors, categories, activeOnly],
  );
  const plotted = graph.nodes.filter((n) => n.kind === "memory").length;
  const available = shownEntities.reduce((sum, e) => sum + e.active + (activeOnly ? 0 : e.superseded), 0);

  const byId = useMemo(() => new Map(shown.map((m) => [m.id, m])), [shown]);
  const pickedMemory = pick?.kind === "memory" ? (byId.get(pick.id) ?? null) : null;
  const pickedEntity =
    pick?.kind === "entity"
      ? (entities.find((e) => e.id === pick.id) ?? null)
      : pickedMemory
        ? (entities.find((e) => e.id === pickedMemory.entity_id) ?? null)
        : null;
  const showDetail = pickedMemory !== null || (pick?.kind === "entity" && pickedEntity !== null);

  const toggleCategory = (key: string) =>
    setCategories((current) => (current.includes(key) ? current.filter((c) => c !== key) : [...current, key]));

  return (
    <Card
      className={`gap-0 overflow-hidden py-0 ${full ? "fixed inset-0 z-50 flex flex-col rounded-none border-0" : ""}`}
    >
      <div className="relative z-20 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-4 py-2.5">
        <div className="flex items-center gap-3">
          <span className="text-[9px] font-medium tracking-[0.2em] text-muted-foreground/80 uppercase">Memory graph</span>
          <span className="font-mono text-[10px] text-muted-foreground/60">
            {state === "loading" ? "loading…" : `${plotted.toLocaleString("en")} of ${available.toLocaleString("en")}`}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <EntityFilter entities={entities} colors={colors} selected={selected} onChange={setSelected} />
          {CATEGORIES.map((c) => (
            <button key={c.key} type="button" aria-pressed={categories.includes(c.key)} onClick={() => toggleCategory(c.key)} className={chip(categories.includes(c.key))}>
              <span className="size-1.5 rounded-full" style={{ background: CATEGORY_COLORS[c.key] }} />
              {c.label}
            </button>
          ))}
          <button type="button" aria-pressed={!activeOnly} onClick={() => setActiveOnly((v) => !v)} className={chip(!activeOnly)}>
            + superseded
          </button>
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
                {mode}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setFull((v) => !v)}
            aria-label={full ? "Exit full screen" : "Full screen"}
            title={full ? "Exit full screen (Esc)" : "Full screen"}
            className="flex size-7 items-center justify-center rounded-full border border-border text-muted-foreground hover:border-primary/40 hover:text-primary"
          >
            {full ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          </button>
        </div>
      </div>

      <div className={`flex min-h-0 ${full ? "flex-1" : "h-[min(66vh,660px)]"}`}>
        <div className="relative min-w-0 flex-1 bg-black">
          {view === "orbit" ? (
            <>
              <GraphCanvas data={graph} pickedId={pick?.id ?? null} onPick={setPick} />
              <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-1.5">
                {CATEGORIES.map((c) => (
                  <span key={c.key} className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/45 px-2 py-0.5 text-[10px] text-white/70 backdrop-blur">
                    <span className="size-1.5 rounded-full" style={{ background: CATEGORY_COLORS[c.key], boxShadow: `0 0 8px ${CATEGORY_COLORS[c.key]}` }} />
                    {c.label}
                  </span>
                ))}
                <span className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/45 px-2 py-0.5 text-[10px] text-white/70 backdrop-blur">
                  <span className="h-px w-3 bg-[#ffc46b]" />
                  supersedes
                </span>
              </div>
              <span className="pointer-events-none absolute right-3 bottom-3 hidden rounded-full border border-white/10 bg-black/45 px-2.5 py-0.5 text-[10px] text-white/55 backdrop-blur sm:block">
                drag to orbit · scroll to zoom · click a node
              </span>
            </>
          ) : (
            <MapView memories={shown} categories={categories} pickedId={pick?.id ?? null} onPick={(id) => setPick({ kind: "memory", id })} />
          )}
          {none ? (
            <p className="absolute inset-0 flex items-center justify-center text-[12px] text-white/50">
              Select an entity to plot its memories.
            </p>
          ) : state === "error" ? (
            <p className="absolute inset-0 flex items-center justify-center text-[12px] text-destructive">
              Could not load the graph. Try again.
            </p>
          ) : state === "loading" ? (
            <span className="absolute top-3 left-3 animate-pulse rounded-full border border-white/10 bg-black/45 px-2.5 py-0.5 text-[10px] text-white/60 backdrop-blur">
              loading…
            </span>
          ) : null}
        </div>

        {showDetail ? (
          <aside className={`${full ? "w-[420px]" : "w-[320px]"} shrink-0 overflow-y-auto border-l border-border bg-card`}>
            <MemoryDetail
              memory={pickedMemory}
              entity={pickedEntity}
              color={pickedEntity ? (colors[pickedEntity.id] ?? "#8b949e") : "#8b949e"}
              successor={pickedMemory?.superseded_by ? (byId.get(pickedMemory.superseded_by) ?? null) : null}
              onPick={(id) => setPick({ kind: "memory", id })}
              onClose={() => setPick(null)}
            />
          </aside>
        ) : null}
      </div>
    </Card>
  );
}

function MapView({
  memories,
  categories,
  pickedId,
  onPick,
}: {
  memories: GraphMemory[];
  categories: string[];
  pickedId: string | null;
  onPick: (id: string) => void;
}) {
  const columns = CATEGORIES.filter((c) => categories.includes(c.key));
  return (
    <div className="absolute inset-0 grid divide-x divide-white/10 overflow-hidden" style={{ gridTemplateColumns: `repeat(${Math.max(columns.length, 1)}, minmax(0, 1fr))` }}>
      {columns.map((column) => {
        const rows = memories.filter((m) => m.category === column.key).reverse();
        return (
          <div key={column.key} className="flex min-h-0 flex-col">
            <div className="flex items-baseline justify-between px-4 py-2.5">
              <span className="flex items-center gap-1.5 text-[10px] tracking-[0.16em] text-white/70 uppercase">
                <span className="size-1.5 rounded-full" style={{ background: CATEGORY_COLORS[column.key] }} />
                {column.label}
              </span>
              <span className="font-mono text-[10px] text-white/40">{rows.length.toLocaleString("en")}</span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-3 pb-3">
              {rows.slice(0, MAP_PER_COLUMN).map((row) => (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => onPick(row.id)}
                  aria-pressed={pickedId === row.id}
                  className={`rounded-md border px-2.5 py-2 text-left transition-colors ${
                    pickedId === row.id ? "border-primary/50 bg-primary/10" : "border-white/10 bg-white/[0.03] hover:border-white/25"
                  }`}
                >
                  <p className="line-clamp-3 text-[11.5px] leading-snug text-white/85">{row.content}</p>
                  <p className="mt-1 font-mono text-[9.5px] text-white/35">
                    {row.created_at ? new Date(row.created_at).toLocaleDateString("en", { day: "numeric", month: "short", year: "2-digit" }) : ""}
                    {row.status === "superseded" ? " · superseded" : ""}
                  </p>
                </button>
              ))}
              {rows.length > MAP_PER_COLUMN ? (
                <p className="px-1 py-2 text-center text-[10px] text-white/35">newest {MAP_PER_COLUMN} of {rows.length.toLocaleString("en")} loaded</p>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
