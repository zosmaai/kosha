/**
 * F1 scale corpus generator. Deterministic synthetic corpus for the 1M scale
 * bench (roadmap Phase 10 / ZOS-390). Pure: no DB, no network, no I/O.
 * Same options produce a deep-equal corpus (mulberry32 seeded).
 *
 * Design: memories belong to topic clusters (a fixed pool of company-memory
 * topics). Each query labels 3 sampled cluster memories as relevant; those
 * memories carry the cluster's unique anchor word plus a per-query tag, and
 * the query text uses only words present in that content, so
 * websearch_to_tsquery (which ANDs every word) matches exactly the relevant
 * set at any density. Without the anchor, ~41k near-identical memories per
 * topic tie in vector and FTS space and recall collapses toward 0 at 1M
 * (verified defect, option A redesign). Up to 3 queries per topic keep the
 * tags unique; more is rejected loudly instead of silently tying. Relevant labels exclude superseded
 * memories: the recall pipeline filters status='active', so a superseded
 * label could never surface and would cap recall by construction. Noise
 * labels are same-entity memories from other clusters. About 2% of memories
 * are superseded (scale leak check). Link edges join consecutive memories
 * within a cluster (canonical order). That is the same related-edge shape
 * production emits (src/edges.ts), so link paths are exercised at 1M.
 * Fictional company "Harborline", same as tests/fixtures/bench-corpus.json.
 * Synthetic only, never real corpus data.
 */

export interface ScaleEntity { name: string; kind: "human" | "agent"; bio: string }

export interface ScaleMemory {
  key: string;
  entity: string;
  category: "fact" | "lesson" | "howto";
  content: string;
  /** key of the memory that replaced this one, null while active */
  superseded_by: string | null;
}

export interface ScaleEdge { from: string; to: string }

export interface ScaleQuery { query: string; entity?: string; relevant: string[]; noise: string[] }

export interface ScaleCorpus {
  entities: ScaleEntity[];
  memories: ScaleMemory[];
  edges: ScaleEdge[];
  queries: ScaleQuery[];
}

export interface ScaleGenOptions {
  memories: number;
  queries: number;
  seed: number;
}

const COMPANY = "Harborline";

const TOPICS = [
  "deploy freeze", "staging deploy window", "canary wait", "backup retention",
  "restore drill", "incident review", "on-call rotation", "escalation policy",
  "pricing page", "roadmap priorities", "customer survey", "auth migration",
  "portal beta", "enterprise deals", "kubernetes version", "namespace template",
  "api rate limit", "api key rotation", "database cluster", "headquarters move",
  "hiring plan", "budget cycle", "vendor renewal", "compliance audit",
] as const;

// One unique anchor word per topic. None of these appears anywhere else in
// generated content (checked against topics, details, scopes, names, and
// every other word pool below), so a query containing the anchor matches
// only that cluster's anchored memories — at any memories-per-topic density.
const ANCHORS = [
  "lantern", "beacon", "compass", "cinder", "driftwood", "ember",
  "fathom", "glimmer", "hollow", "juniper", "kestrel", "lumen",
  "mosaic", "nimbus", "onyx", "pinnacle", "quartz", "ravel",
  "summit", "tundra", "umber", "vellum", "wren", "xenon",
] as const;

// Up to 3 queries can share one topic (64 queries / 24 topics). The tag
// makes each of their relevant sets FTS-disjoint: without it, 9 anchored
// memories tie and only ~3/5 of the labels can surface in top-5.
const TAGS = ["draft", "final", "copy"] as const;
const MAX_QUERIES_PER_TOPIC = TAGS.length;

const DETAILS = [
  "confirmed in the last quarterly review",
  "changed after the March incident",
  "tracked in the engineering handbook",
  "agreed with the SRE team",
  "updated during the portal revamp",
  "recorded in the runbook",
  "raised by the on-call lead",
  "approved in the budget cycle",
  "flagged by the compliance audit",
  "revised after the restore drill",
  "scoped during the roadmap review",
  "signed off by the platform team",
] as const;

const SCOPES = [
  "company-wide", "for the core platform", "in the pilot group", "for one product line",
  "for the data team", "for the security team", "for the mobile app", "across all regions",
] as const;

const FIRST_NAMES = [
  "maya", "jonas", "lin", "priya", "tomas", "ada", "rui", "noor", "felix", "ida",
  "marco", "sena", "dev", "ana", "kai", "rosa", "nils", "zoe", "omar", "vetle",
] as const;

const LAST_NAMES = [
  "brock", "dal", "okafor", "pereira", "quinn", "rivere", "sand", "torres",
  "uly", "veen", "wood", "xu", "yilmaz", "zhang", "akers",
] as const;

const AGENT_NAMES = ["oncall-bot", "deploy-bot", "docs-bot", "security-bot", "budget-bot"] as const;

const CATEGORIES = ["fact", "lesson", "howto"] as const;

// Query words come only from words guaranteed present in the anchored memory
// content (topic + anchor + "memo"): websearch_to_tsquery ANDs every word,
// so a word absent from the content zeroes the FTS arm (verified 1M defect:
// "current state" / "last reviewed" matched 0 rows).
const QUERY_TEMPLATES = [
  (topic: string, anchor: string, tag: string) => `${topic} ${anchor} ${tag} memo`,
  (topic: string, anchor: string, tag: string) => `${anchor} ${tag} memo ${topic}`,
  (topic: string, anchor: string, tag: string) => `${topic} memo ${tag} ${anchor}`,
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, xs: readonly T[]): T {
  return xs[Math.floor(rng() * xs.length)];
}

/** n distinct members of xs in rng order (n <= xs.length). */
function sample<T>(rng: () => number, xs: readonly T[], n: number): T[] {
  const pool = [...xs];
  const out: T[] = [];
  for (let i = 0; i < n && pool.length > 0; i += 1) {
    out.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
  }
  return out;
}

/** Zero-padded so lexicographic order equals generation order (canonical edges). */
function key(i: number): string {
  return `m${String(i + 1).padStart(7, "0")}`;
}

function contentFor(
  category: (typeof CATEGORIES)[number],
  topic: string,
  marked: string | null,
  detail: string,
  scope: string,
  clause: string,
  serial: string,
): string {
  // Anchored (relevant) memories carry the cluster anchor word and query tag
  // so a query containing them matches exactly this memory set;
  // non-anchored content is unchanged.
  const subject = marked === null ? topic : `${topic} ${marked}`;
  switch (category) {
    case "fact":
      return `${COMPANY}'s ${subject} ${scope}: ${detail}, ${clause} (ref ${serial}).`;
    case "lesson":
      return `The ${subject} lesson ${scope}: ${detail}, ${clause} (ref ${serial}).`;
    case "howto":
      return `For ${subject} ${scope}, ${detail}, ${clause} (ref ${serial}).`;
  }
}

export function generateScaleCorpus(opts: ScaleGenOptions): ScaleCorpus {
  if (!Number.isInteger(opts.memories) || opts.memories < 100) {
    throw new Error(`scale-gen: memories must be an integer >= 100, got ${opts.memories}`);
  }
  if (!Number.isInteger(opts.queries) || opts.queries < 1) {
    throw new Error(`scale-gen: queries must be an integer >= 1, got ${opts.queries}`);
  }
  if (!Number.isInteger(opts.seed)) {
    throw new Error(`scale-gen: seed must be an integer, got ${opts.seed}`);
  }
  if (opts.queries > TOPICS.length * MAX_QUERIES_PER_TOPIC) {
    throw new Error(
      `scale-gen: queries must be <= ${TOPICS.length * MAX_QUERIES_PER_TOPIC} ` +
      `(${MAX_QUERIES_PER_TOPIC} per topic keep the relevant sets FTS-disjoint), got ${opts.queries}`,
    );
  }
  const rng = mulberry32(opts.seed);
  const n = opts.memories;
  const clusterCount = TOPICS.length;

  // Entities: humans fill FIRST_NAMES x LAST_NAMES uniquely (20 x 15 = 300).
  // A handful of agents lead the list. entityCount scales with n (1M -> 200).
  const entityCount = Math.max(8, Math.ceil(n / 5000));
  const agentCount = Math.min(AGENT_NAMES.length, Math.max(1, Math.floor(entityCount / 50)));
  // Human names come from FIRST_NAMES x LAST_NAMES. Above that the UNIQUE
  // constraint on entities.name breaks, so fail loudly instead of mid-seed.
  const namePool = FIRST_NAMES.length * LAST_NAMES.length;
  if (entityCount - agentCount > namePool) {
    throw new Error(
      `scale-gen: needs ${entityCount - agentCount} human entities but only ${namePool} unique names exist; ` +
      `raise memories no higher than ~${(namePool + agentCount) * 5000} or add names`,
    );
  }
  const entities: ScaleEntity[] = [];
  for (let i = 0; i < agentCount; i += 1) {
    entities.push({ name: AGENT_NAMES[i], kind: "agent", bio: `agent at ${COMPANY}` });
  }
  for (let i = 0; i < entityCount - agentCount; i += 1) {
    entities.push({
      name: `${FIRST_NAMES[i % FIRST_NAMES.length]}.${LAST_NAMES[Math.floor(i / FIRST_NAMES.length) % LAST_NAMES.length]}`,
      kind: "human",
      bio: `engineer at ${COMPANY}`,
    });
  }

  // Superseded pass first: relevant labels must exclude superseded memories
  // (the recall pipeline filters status='active', so a superseded label could
  // never surface and would cap recall by construction).
  const supersededKeys = new Set<string>();
  for (let i = 0; i < n; i += 1) {
    if (rng() < 0.02) supersededKeys.add(key(i));
  }

  // Query structure pass before content generation: the anchor must be
  // embedded in exactly the relevant memories, so their keys are picked
  // first. Clusters round-robin; every second query is entity-scoped and
  // picks its entity from the cluster's members, then relevant labels from
  // that entity's members only, so the entity filter can never hide a
  // relevant label.
  const planned: { cluster: number; tag: string; entity?: string; relevant: string[] }[] = [];
  for (let q = 0; q < opts.queries; q += 1) {
    const c = q % clusterCount;
    const members: { k: string; e: string }[] = [];
    for (let i = c; i < n; i += clusterCount) {
      members.push({ k: key(i), e: entities[i % entities.length].name });
    }
    const scoped = q % 2 === 0;
    let entity: string | undefined;
    let relevantPool = members;
    if (scoped) {
      const entitySet = [...new Set(members.map((m) => m.e))];
      entity = pick(rng, entitySet);
      relevantPool = members.filter((m) => m.e === entity);
    }
    relevantPool = relevantPool.filter((m) => !supersededKeys.has(m.k));
    const picked = sample(rng, relevantPool, Math.min(3, relevantPool.length));
    planned.push({ cluster: c, tag: TAGS[Math.floor(q / clusterCount) % TAGS.length], entity, relevant: picked.map((m) => m.k) });
  }
  // key -> "anchor tag memo" marker for the anchored (relevant) memories.
  const markedByKey = new Map<string, string>();
  for (const p of planned) {
    for (const k of p.relevant) markedByKey.set(k, `${ANCHORS[p.cluster]} ${p.tag} memo`);
  }

  const memories: ScaleMemory[] = [];
  for (let i = 0; i < n; i += 1) {
    const cluster = i % clusterCount;
    const topic = TOPICS[cluster];
    const detail = pick(rng, DETAILS);
    const scope = pick(rng, SCOPES);
    const category = CATEGORIES[i % CATEGORIES.length];
    // A unique clause per memory. A bare serial is not a fact, so vector and
    // FTS tie on near-identical text and recall collapses toward 0 at 1M.
    const clause = `since ${2021 + (i % 5)}-${String((i % 12) + 1).padStart(2, "0")}, affecting ${1 + (i % 40)} services`;
    const replacement = i + clusterCount < n ? key(i + clusterCount) : null;
    memories.push({
      key: key(i),
      entity: entities[i % entities.length].name,
      category,
      content: contentFor(category, topic, markedByKey.get(key(i)) ?? null, detail, scope, clause, String(i + 1)),
      superseded_by: supersededKeys.has(key(i)) ? replacement : null,
    });
  }

  // Links: consecutive memories within a cluster, canonical order, one row
  // per unordered pair (mirrors src/edges.ts related-edge semantics).
  const edges: ScaleEdge[] = [];
  for (let i = 0; i + clusterCount < n; i += 1) {
    edges.push({ from: key(i), to: key(i + clusterCount) });
  }

  const byEntity = new Map<string, string[]>();
  for (const m of memories) {
    const list = byEntity.get(m.entity);
    if (list) list.push(m.key);
    else byEntity.set(m.entity, [m.key]);
  }
  const clusterOf = (k: string): number => (parseInt(k.slice(1), 10) - 1) % clusterCount;

  // Noise labels: same-entity memories from other clusters (scoped) or any
  // other-cluster memory (unscoped), so noiseRate is not diluted.
  const queries: ScaleQuery[] = [];
  for (let q = 0; q < planned.length; q += 1) {
    const p = planned[q];
    const relevantSet = new Set(p.relevant);
    let noise: string[] = [];
    if (p.entity) {
      const candidates = (byEntity.get(p.entity) ?? []).filter(
        (k) => clusterOf(k) !== p.cluster && !relevantSet.has(k),
      );
      noise = sample(rng, candidates, Math.min(5, candidates.length));
      if (noise.length < 5) {
        const taken = new Set([...p.relevant, ...noise]);
        const global = memories.map((m) => m.key).filter((k) => !taken.has(k) && clusterOf(k) !== p.cluster);
        noise = [...noise, ...sample(rng, global, 5 - noise.length)];
      }
    } else {
      const global = memories.map((m) => m.key).filter((k) => !relevantSet.has(k) && clusterOf(k) !== p.cluster);
      noise = sample(rng, global, Math.min(5, global.length));
    }
    queries.push({
      query: QUERY_TEMPLATES[q % QUERY_TEMPLATES.length](TOPICS[p.cluster], ANCHORS[p.cluster], p.tag),
      entity: p.entity,
      relevant: p.relevant,
      noise,
    });
  }

  return { entities, memories, edges, queries };
}