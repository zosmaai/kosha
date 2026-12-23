import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { EntityStat } from "@/components/entity-filter";
import { GraphCard } from "@/components/graph-card";
import { ActivityBars, EntityBreakdown } from "@/components/overview-panels";
import { PageHeader } from "@/components/page-header";
import { Shell } from "@/components/shell";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { curationStats } from "@/lib/curation";
import { entityColors } from "@/lib/graph";
import { koshaDeps } from "@/lib/kosha";
import { getPool } from "@/lib/pool";
import { getUser } from "@/lib/session";
import { viewerScope } from "@/lib/access";
import { visibilityClause } from "@kosha/access";

type Counts = {
  memories: number;
  entities: number;
  superseded: number;
  fact: number;
  lesson: number;
  howto: number;
  latest: string | null;
};

type Recent = { id: string; category: string; content: string; entity: string; created_at: string };

const CATEGORY_TONE: Record<string, string> = {
  fact: "border-chart-1/35 text-chart-1",
  lesson: "border-chart-2/35 text-chart-2",
  howto: "border-chart-5/35 text-chart-5",
};

const shortDate = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });

export default async function OverviewPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/graph");

  const pool = getPool();
  // Governance scope from the wrapped Db (getPool() is a raw pg.Pool; its
  // query() returns QueryResult, not rows — getSettings needs the wrapper).
  const scope = await viewerScope(koshaDeps().db, user);
  const recentVis = visibilityClause(scope, "e", 1);
  const [{ rows: totals }, { rows: recent }, { rows: entities }, { rows: activity }, curation] = await Promise.all([
    pool.query<Counts>(
      `SELECT (SELECT count(*) FROM memories WHERE status = 'active')::int AS memories,
              (SELECT count(*) FROM entities)::int AS entities,
              (SELECT count(*) FROM memories WHERE status = 'superseded')::int AS superseded,
              (SELECT count(*) FROM memories WHERE status = 'active' AND category = 'fact')::int AS fact,
              (SELECT count(*) FROM memories WHERE status = 'active' AND category = 'lesson')::int AS lesson,
              (SELECT count(*) FROM memories WHERE status = 'active' AND category = 'howto')::int AS howto,
              (SELECT max(created_at) FROM memories)::text AS latest`,
    ),
    pool.query<Recent>(
      `SELECT m.id, m.category, m.content, e.name AS entity, m.created_at::text AS created_at
         FROM memories m JOIN entities e ON e.id = m.entity_id
        WHERE m.status = 'active'${recentVis.sql ? ` AND ${recentVis.sql}` : ""}
        ORDER BY m.created_at DESC
        LIMIT 7`,
      recentVis.params,
    ),
    pool.query<EntityStat>(
      `SELECT e.id, e.kind, e.name,
              count(m.id) FILTER (WHERE m.status = 'active')::int AS active,
              count(m.id) FILTER (WHERE m.status = 'superseded')::int AS superseded,
              count(m.id) FILTER (WHERE m.status = 'active' AND m.category = 'fact')::int AS fact,
              count(m.id) FILTER (WHERE m.status = 'active' AND m.category = 'lesson')::int AS lesson,
              count(m.id) FILTER (WHERE m.status = 'active' AND m.category = 'howto')::int AS howto,
              max(m.created_at)::text AS latest
         FROM entities e LEFT JOIN memories m ON m.entity_id = e.id
        GROUP BY e.id ORDER BY e.name`,
    ),
    pool.query<{ d: string; n: number }>(
      `SELECT (created_at AT TIME ZONE 'UTC')::date::text AS d, count(*)::int AS n
         FROM memories WHERE created_at > now() - interval '31 days' GROUP BY 1`,
    ),
    curationStats(getPool(), scope),
  ]);

  const colors = entityColors(entities);

  const counts = totals[0] ?? { memories: 0, entities: 0, superseded: 0, fact: 0, lesson: 0, howto: 0, latest: null };
  const total = Math.max(counts.memories, 1);
  const mix = [
    { key: "fact", label: "Facts", n: counts.fact, color: "bg-chart-1", text: "text-chart-1" },
    { key: "lesson", label: "Lessons", n: counts.lesson, color: "bg-chart-2", text: "text-chart-2" },
    { key: "howto", label: "How-to", n: counts.howto, color: "bg-chart-5", text: "text-chart-5" },
  ];

  const kpis = [
    { label: "Active memories", value: counts.memories.toLocaleString("en"), note: "current, not superseded" },
    { label: "Superseded", value: counts.superseded.toLocaleString("en"), note: "corrected, kept for history" },
    { label: "Entities", value: counts.entities.toLocaleString("en"), note: "humans and agents" },
    {
      label: "Newest write",
      value: counts.latest ? shortDate.format(new Date(counts.latest)) : "—",
      note: counts.latest ? new Date(counts.latest).getFullYear().toString() : "nothing stored yet",
    },
  ];

  return (
    <Shell user={user}>
      <PageHeader
        title="Overview"
        description="One store of what the company has decided, learned and how it does things — recalled by people and agents alike."
      >
        <Badge
          variant="outline"
          className="h-6 rounded-full border-primary/30 bg-primary/8 px-2.5 text-[10px] font-normal tracking-wide text-primary uppercase"
        >
          <span className="mr-1.5 size-1.5 rounded-full bg-primary" />
          Live · {user.entity}
        </Badge>
      </PageHeader>

      <Card className="grid grid-cols-2 gap-0 py-0 lg:grid-cols-4">
        {kpis.map((kpi, index) => (
          <div
            key={kpi.label}
            className={`px-5 py-4 ${index > 0 ? "border-l border-border" : ""} ${index === 2 ? "border-t border-border lg:border-t-0" : ""} ${index === 3 ? "border-t border-border lg:border-t-0" : ""}`}
          >
            <p className="text-[9px] font-medium tracking-[0.2em] text-muted-foreground/80 uppercase">
              {kpi.label}
            </p>
            <p
              className={`mt-2 font-display text-[32px] leading-none tracking-tight ${index === 0 ? "text-primary" : ""}`}
            >
              {kpi.value}
            </p>
            <p className="mt-1.5 text-[10.5px] text-muted-foreground/70">{kpi.note}</p>
          </div>
        ))}
      </Card>

      <div className="mt-4">
        <GraphCard entities={entities} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="gap-0 py-0">
          <CardHeader className="border-b border-border px-4 py-2.5">
            <CardTitle className="text-[9px] font-medium tracking-[0.2em] text-muted-foreground/80 uppercase">
              Composition
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-5 px-4 py-5">
            {mix.map((item) => (
              <div key={item.key}>
                <div className="mb-2 flex items-baseline justify-between">
                  <span className="text-[12px] text-muted-foreground">{item.label}</span>
                  <span className="font-mono text-[11px] tabular-nums text-foreground/80">
                    {item.n.toLocaleString("en")}
                    <span className="ml-1.5 text-muted-foreground/50">
                      {Math.round((item.n / total) * 100)}%
                    </span>
                  </span>
                </div>
                <div className="h-[3px] overflow-hidden rounded-full bg-muted">
                  <div className={`h-full rounded-full ${item.color}`} style={{ width: `${(item.n / total) * 100}%` }} />
                </div>
              </div>
            ))}
            <p className="mt-auto border-t border-border pt-4 text-[10.5px] leading-relaxed text-muted-foreground/70">
              A correction supersedes an entry instead of deleting it, so recall only ever returns what is still
              true.
            </p>
          </CardContent>
        </Card>

        <EntityBreakdown entities={entities} colors={colors} />
        <ActivityBars rows={activity} />
      </div>

      <Card className="mt-4 gap-0 py-0">
        <CardHeader className="flex items-center justify-between border-b border-border px-4 py-2.5">
          <CardTitle className="text-[9px] font-medium tracking-[0.2em] text-muted-foreground/80 uppercase">
            Curation
          </CardTitle>
          <span className="text-[10px] text-muted-foreground/60">
            {curation.orphans.toLocaleString("en")} unlinked · {curation.superseded.length.toLocaleString("en")} superseded
          </span>
        </CardHeader>
        <CardContent className="grid gap-6 px-4 py-5 lg:grid-cols-3">
          <div>
            <p className="mb-2 text-[12px] text-muted-foreground">Superseded chains</p>
            {curation.superseded.length === 0 ? (
              <p className="text-[12px] text-muted-foreground/70">Nothing superseded yet.</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {curation.superseded.map((row) => (
                  <li key={row.id} className="text-[12px] leading-relaxed">
                    {row.content.slice(0, 80)}
                    <span className="ml-1.5 text-muted-foreground/70">
                      → {row.successor_status ?? "dangling"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <p className="mb-2 text-[12px] text-muted-foreground">Orphan insights</p>
            <p className="font-display text-[24px] leading-none">{curation.orphans.toLocaleString("en")}</p>
            <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted-foreground/70">
              Active memories with no related or derives-from links yet.
            </p>
          </div>
          <div>
            <p className="mb-2 text-[12px] text-muted-foreground">Per-source ingest</p>
            {curation.sources.length === 0 ? (
              <p className="text-[12px] text-muted-foreground/70">No backfilled sources yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-0 text-[9px] tracking-[0.16em] uppercase">Entity</TableHead>
                    <TableHead className="text-right text-[9px] tracking-[0.16em] uppercase">Files</TableHead>
                    <TableHead className="text-right text-[9px] tracking-[0.16em] uppercase">Stored</TableHead>
                    <TableHead className="pr-0 text-right text-[9px] tracking-[0.16em] uppercase">Failed</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {curation.sources.map((row) => (
                    <TableRow key={row.entity}>
                      <TableCell className="pl-0 text-[12px]">{row.entity}</TableCell>
                      <TableCell className="text-right font-mono text-[11px] tabular-nums">{row.files}</TableCell>
                      <TableCell className="text-right font-mono text-[11px] tabular-nums">{row.inserted}</TableCell>
                      <TableCell className="pr-0 text-right font-mono text-[11px] tabular-nums">{row.failed}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </CardContent>
      </Card>

      <Card className="mt-4 gap-0 py-0">
        <CardHeader className="flex items-center justify-between border-b border-border px-4 py-2.5">
          <CardTitle className="text-[9px] font-medium tracking-[0.2em] text-muted-foreground/80 uppercase">
            Newest memories
          </CardTitle>
          <span className="text-[10px] text-muted-foreground/60">latest {recent.length} writes</span>
        </CardHeader>
        <CardContent className="px-0">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-4 text-[9px] tracking-[0.16em] uppercase">Category</TableHead>
                <TableHead className="text-[9px] tracking-[0.16em] uppercase">Entity</TableHead>
                <TableHead className="text-[9px] tracking-[0.16em] uppercase">Memory</TableHead>
                <TableHead className="pr-4 text-right text-[9px] tracking-[0.16em] uppercase">Written</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recent.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-12 text-center text-[13px] text-muted-foreground">
                    Nothing stored yet. Add the first memory from Memories.
                  </TableCell>
                </TableRow>
              ) : (
                recent.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="pl-4">
                      <Badge
                        variant="outline"
                        className={`h-5 rounded-full px-2 text-[9.5px] tracking-wide ${CATEGORY_TONE[row.category] ?? ""}`}
                      >
                        {row.category}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-[11.5px] text-muted-foreground">{row.entity}</TableCell>
                    <TableCell className="text-[12.5px]">{row.content}</TableCell>
                    <TableCell className="pr-4 text-right font-mono text-[10.5px] whitespace-nowrap text-muted-foreground/60">
                      {shortDate.format(new Date(row.created_at))}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </Shell>
  );
}
