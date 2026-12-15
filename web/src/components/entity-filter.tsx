"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export type EntityStat = {
  id: string;
  kind: string;
  name: string;
  active: number;
  superseded: number;
  fact: number;
  lesson: number;
  howto: number;
  latest: string | null;
};

export function EntityFilter({
  entities,
  colors,
  selected,
  onChange,
}: {
  entities: EntityStat[];
  colors: Record<string, string>;
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const chosen = new Set(selected);

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  const toggle = (id: string) => onChange(chosen.has(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  const label =
    selected.length === entities.length
      ? "All entities"
      : selected.length === 0
        ? "No entities"
        : selected.length === 1
          ? (entities.find((e) => e.id === selected[0])?.name ?? "1 entity")
          : `${selected.length} of ${entities.length} entities`;

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex h-7 items-center gap-1.5 rounded-full border border-border bg-background/60 px-3 text-[11px] text-foreground/90 transition-colors hover:border-primary/40"
      >
        <span className="flex -space-x-1">
          {entities
            .filter((e) => chosen.has(e.id))
            .slice(0, 4)
            .map((e) => (
              <span key={e.id} className="size-2 rounded-full ring-1 ring-background" style={{ background: colors[e.id] }} />
            ))}
        </span>
        {label}
        <ChevronDown className={`size-3 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open ? (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute top-9 right-0 z-30 w-72 overflow-hidden rounded-xl border border-border bg-popover/95 shadow-2xl backdrop-blur-xl"
        >
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <span className="text-[9px] tracking-[0.2em] text-muted-foreground/80 uppercase">Entities</span>
            <span className="flex gap-1">
              <button
                type="button"
                onClick={() => onChange(entities.map((e) => e.id))}
                className="rounded-full border border-border px-2 py-0.5 text-[10px] text-foreground/80 hover:border-primary/40 hover:text-primary"
              >
                Select all
              </button>
              <button
                type="button"
                onClick={() => onChange([])}
                className="rounded-full border border-border px-2 py-0.5 text-[10px] text-foreground/80 hover:border-primary/40 hover:text-primary"
              >
                Clear
              </button>
            </span>
          </div>
          <ul className="max-h-72 overflow-y-auto py-1">
            {entities.map((entity) => {
              const on = chosen.has(entity.id);
              return (
                <li key={entity.id} role="option" aria-selected={on} className="group flex items-center hover:bg-muted/50">
                  <button type="button" onClick={() => toggle(entity.id)} className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2 text-left">
                    <span
                      className={`flex size-4 shrink-0 items-center justify-center rounded border ${on ? "border-transparent" : "border-border"}`}
                      style={on ? { background: colors[entity.id] } : undefined}
                    >
                      {on ? <Check className="size-3 text-black" strokeWidth={3} /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] text-foreground">{entity.name}</span>
                      <span className="block text-[10px] text-muted-foreground/70">
                        {entity.kind} · {(entity.active + entity.superseded).toLocaleString("en")} memories
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onChange([entity.id])}
                    className="mr-3 rounded-full px-2 py-0.5 text-[10px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:text-primary focus-visible:opacity-100"
                  >
                    only
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
