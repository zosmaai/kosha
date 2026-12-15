"use client";

import { X } from "lucide-react";
import type { EntityStat } from "@/components/entity-filter";
import { CATEGORY_COLORS, type GraphMemory } from "@/lib/graph";

const when = (iso?: string) =>
  iso ? new Date(iso).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" }) : "—";

function Field({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div>
      <dt className="text-[9px] tracking-[0.18em] text-muted-foreground/70 uppercase">{label}</dt>
      <dd className="mt-0.5 font-mono text-[11px] break-all text-foreground/85">{value}</dd>
    </div>
  );
}

export function MemoryDetail({
  memory,
  entity,
  color,
  successor,
  onPick,
  onClose,
}: {
  memory: GraphMemory | null;
  entity: EntityStat | null;
  color: string;
  /** The memory that replaced this one, when it is loaded in the graph. */
  successor: GraphMemory | null;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const close = (
    <button
      type="button"
      onClick={onClose}
      aria-label="Close details"
      className="rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <X className="size-3.5" />
    </button>
  );

  if (memory) {
    const tone = CATEGORY_COLORS[memory.category] ?? "#8b949e";
    return (
      <div className="flex flex-col gap-4 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <span className="size-2 rounded-full" style={{ background: tone, boxShadow: `0 0 10px ${tone}` }} />
            <span className="text-[10px] tracking-[0.18em] uppercase" style={{ color: tone }}>
              {memory.category}
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[9.5px] ${
                memory.status === "active" ? "border-chart-5/40 text-chart-5" : "border-chart-3/40 text-chart-3"
              }`}
            >
              {memory.status}
            </span>
          </span>
          {close}
        </div>
        <p className="text-[13px] leading-relaxed break-words whitespace-pre-wrap text-foreground/95">{memory.content}</p>
        {successor ? (
          <button
            type="button"
            onClick={() => onPick(successor.id)}
            className="rounded-lg border border-chart-3/30 bg-chart-3/5 px-3 py-2 text-left text-[11px] text-foreground/80 hover:border-chart-3/60"
          >
            <span className="text-[9px] tracking-[0.18em] text-chart-3 uppercase">Replaced by</span>
            <span className="mt-1 line-clamp-3 block">{successor.content}</span>
          </button>
        ) : memory.superseded_by ? (
          <p className="text-[11px] text-muted-foreground/70">Replaced by a memory outside the current view.</p>
        ) : null}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-border pt-4">
          <div>
            <dt className="text-[9px] tracking-[0.18em] text-muted-foreground/70 uppercase">Entity</dt>
            <dd className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-foreground/90">
              <span className="size-1.5 rounded-full" style={{ background: color }} />
              {entity?.name ?? "?"}
            </dd>
          </div>
          <Field label="Written" value={when(memory.created_at)} />
          <Field label="By" value={memory.by} />
          <Field label="Model" value={memory.model} />
          <Field label="Machine" value={memory.machine} />
          <Field label="Session" value={memory.session_id?.slice(0, 13)} />
          <div className="col-span-2">
            <Field label="Working dir" value={memory.cwd} />
          </div>
          <div className="col-span-2">
            <Field label="Memory id" value={memory.id} />
          </div>
        </dl>
      </div>
    );
  }

  if (!entity) return null;
  const total = entity.active + entity.superseded;
  const mix = [
    { key: "fact", n: entity.fact },
    { key: "lesson", n: entity.lesson },
    { key: "howto", n: entity.howto },
  ];
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <span className="size-2.5 rounded-full" style={{ background: color, boxShadow: `0 0 12px ${color}` }} />
          <span className="font-display text-[20px] leading-none">{entity.name}</span>
        </span>
        {close}
      </div>
      <p className="text-[10px] tracking-[0.18em] text-muted-foreground/80 uppercase">{entity.kind}</p>
      <dl className="grid grid-cols-3 gap-3 border-t border-border pt-4">
        {[
          ["Active", entity.active],
          ["Superseded", entity.superseded],
          ["Total", total],
        ].map(([label, n]) => (
          <div key={label}>
            <dt className="text-[9px] tracking-[0.18em] text-muted-foreground/70 uppercase">{label}</dt>
            <dd className="mt-1 font-display text-[22px] leading-none">{Number(n).toLocaleString("en")}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-col gap-2.5">
        {mix.map((item) => (
          <div key={item.key}>
            <div className="mb-1 flex justify-between text-[11px] text-muted-foreground">
              <span className="capitalize">{item.key}</span>
              <span className="font-mono">{item.n.toLocaleString("en")}</span>
            </div>
            <div className="h-[3px] overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full"
                style={{ width: `${(item.n / Math.max(entity.active, 1)) * 100}%`, background: CATEGORY_COLORS[item.key] }}
              />
            </div>
          </div>
        ))}
      </div>
      <Field label="Latest write" value={entity.latest ? when(entity.latest) : null} />
    </div>
  );
}
