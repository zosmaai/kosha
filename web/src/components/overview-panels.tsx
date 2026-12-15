import type { EntityStat } from "@/components/entity-filter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CATEGORY_COLORS } from "@/lib/graph";

const day = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "2-digit", timeZone: "UTC" });
const title = "text-[9px] font-medium tracking-[0.2em] text-muted-foreground/80 uppercase";

/** One row per entity: how much it holds, split by category, bar length relative to the biggest entity. */
export function EntityBreakdown({ entities, colors }: { entities: EntityStat[]; colors: Record<string, string> }) {
  const rows = [...entities].sort((a, b) => b.active + b.superseded - (a.active + a.superseded));
  const biggest = Math.max(...rows.map((e) => e.active), 1);
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-b border-border px-4 py-2.5">
        <CardTitle className={title}>Entities</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 px-4 py-4">
        {rows.map((entity) => (
          <div key={entity.id}>
            <div className="mb-1.5 flex items-baseline justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2 text-[12.5px]">
                <span className="size-2 shrink-0 rounded-full" style={{ background: colors[entity.id], boxShadow: `0 0 8px ${colors[entity.id]}` }} />
                <span className="truncate">{entity.name}</span>
                <span className="text-[9.5px] tracking-wide text-muted-foreground/60 uppercase">{entity.kind}</span>
              </span>
              <span className="font-mono text-[11px] whitespace-nowrap tabular-nums text-foreground/80">
                {entity.active.toLocaleString("en")}
                <span className="ml-1.5 text-muted-foreground/50">+{entity.superseded.toLocaleString("en")} old</span>
              </span>
            </div>
            <div className="flex h-[4px] overflow-hidden rounded-full bg-muted" style={{ width: `${Math.max((entity.active / biggest) * 100, entity.active ? 2 : 0)}%` }}>
              {(["fact", "lesson", "howto"] as const).map((key) => (
                <div key={key} style={{ flex: entity[key], background: CATEGORY_COLORS[key] }} />
              ))}
            </div>
            <p className="mt-1 font-mono text-[9.5px] text-muted-foreground/50">
              {entity.latest ? `last write ${day.format(new Date(entity.latest))}` : "no writes yet"}
            </p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/** Writes per day for the last 30 days. Backfills land in one day, so heights are square-root scaled. */
export function ActivityBars({ rows }: { rows: { d: string; n: number }[] }) {
  const counts = new Map(rows.map((r) => [r.d, r.n]));
  const now = new Date();
  const series = Array.from({ length: 30 }, (_, i) => {
    const key = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29 + i)).toISOString().slice(0, 10);
    return { key, n: counts.get(key) ?? 0 };
  });
  const peak = Math.max(...series.map((s) => s.n), 1);
  const total = series.reduce((sum, s) => sum + s.n, 0);
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="flex items-center justify-between border-b border-border px-4 py-2.5">
        <CardTitle className={title}>Writes per day</CardTitle>
        <span className="text-[10px] text-muted-foreground/60">last 30 days · {total.toLocaleString("en")}</span>
      </CardHeader>
      <CardContent className="px-4 py-4">
        <div className="flex h-28 items-end gap-[3px]">
          {series.map((s) => (
            <div
              key={s.key}
              title={`${s.key}: ${s.n.toLocaleString("en")}`}
              className="flex-1 rounded-t-sm bg-primary/80"
              style={{ height: s.n ? `${Math.max(Math.sqrt(s.n / peak) * 100, 4)}%` : "2px", opacity: s.n ? 1 : 0.25 }}
            />
          ))}
        </div>
        <div className="mt-2 flex justify-between font-mono text-[9.5px] text-muted-foreground/50">
          <span>{series[0].key.slice(5)}</span>
          <span>peak {peak.toLocaleString("en")}</span>
          <span>{series[29].key.slice(5)}</span>
        </div>
      </CardContent>
    </Card>
  );
}
