import { createSign } from "node:crypto";
import type { Adapter, AdapterDeps, CollectResult, SourceItem } from "./adapters";
import { SourceConfigError, type SourceRow } from "./sources";

export const TOKEN_URI = "https://oauth2.googleapis.com/token";

/** The four read scopes the admin authorizes for domain-wide delegation. */
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/chat.spaces.readonly",
  "https://www.googleapis.com/auth/chat.messages.readonly",
] as const;

const GMAIL_SCOPE = GOOGLE_SCOPES[0];
const DRIVE_SCOPE = GOOGLE_SCOPES[1];
const CHAT_SCOPES = [GOOGLE_SCOPES[2], GOOGLE_SCOPES[3]];

export class GoogleAuthError extends Error {}
export class GoogleApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface ServiceAccount {
  clientEmail: string;
  privateKey: string;
}

export function parseServiceAccount(json: string): ServiceAccount {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new GoogleAuthError("service account key is not valid JSON");
  }
  const clientEmail = parsed.client_email;
  const privateKey = parsed.private_key;
  if (typeof clientEmail !== "string" || !clientEmail.includes("@")) {
    throw new GoogleAuthError("service account key: client_email missing");
  }
  if (typeof privateKey !== "string" || !privateKey.includes("BEGIN PRIVATE KEY")) {
    throw new GoogleAuthError("service account key: private_key missing");
  }
  return { clientEmail, privateKey };
}

function b64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

/** RS256 assertion for the JWT-bearer grant. `subject` enables domain-wide
 *  delegation impersonation (Gmail per-mailbox). Exported for tests. */
export function serviceAccountJwt(sa: ServiceAccount, scopes: string[], subject?: string, now = Math.floor(Date.now() / 1000)): string {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  // NumericDate claims stay numbers (JWT spec), not strings.
  const claims: Record<string, string | number> = {
    iss: sa.clientEmail,
    scope: scopes.join(" "),
    aud: TOKEN_URI,
    exp: now + 3600,
    iat: now,
  };
  if (subject) claims.sub = subject;
  const unsigned = `${header}.${b64url(JSON.stringify(claims))}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(sa.privateKey);
  return `${unsigned}.${b64url(signature)}`;
}

export async function serviceAccountToken(sa: ServiceAccount, scopes: string[], fetchImpl: typeof fetch = fetch, subject?: string): Promise<string> {
  const assertion = serviceAccountJwt(sa, scopes, subject);
  const res = await fetchImpl(TOKEN_URI, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!res.ok) throw new GoogleAuthError(`token exchange failed: HTTP ${res.status}`);
  const body = (await res.json()) as { access_token?: string };
  if (!body.access_token) throw new GoogleAuthError("token exchange returned no access_token");
  return body.access_token;
}

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const CHAT_API = "https://chat.googleapis.com/v1";

/** Per-item ceiling before distillation (a pathological email/doc must not
 *  explode the chunk loop). captureTurns chunks internally below this. */
export const ITEM_MAX_CHARS = 100_000;
const PAGE_SIZE = 100;
/** Pages per list call per tick — the rest waits for the next tick (cursor
 *  re-listing is deduped by packet sha). */
const MAX_PAGES_PER_TICK = 5;

export interface GmailDrain {
  /** Exact query that issued `pageToken` (Gmail tokens are query-bound). */
  q: string;
  pageToken: string;
  /** Newest internalDate seen in this drain (provisional watermark). */
  newest: number;
  /** Oldest message successfully processed in this drain (0 = none yet). */
  oldest: number;
  /** Pre-drain cursor floor (or first-run null/now) the drain cannot pass. */
  since: number | null;
}

export interface GoogleCursor {
  gmail?: Record<string, number>;
  /** In-flight Gmail backlog drains: the exact query + continuation token a
   *  capped tick left off at, plus the watermarks needed to finish and to
   *  fall back safely if the token dies. Gmail lists newest-first, so a date
   *  watermark alone re-fetches the newest page forever and never reaches the
   *  deeper backlog. Replaced wholesale per tick. */
  gmailDrains?: Record<string, GmailDrain>;
  drive?: Record<string, string>;
  chat?: Record<string, string>; // space name → last createTime (ISO)
}

export interface CollectDeps {
  fetchImpl: typeof fetch;
  log: (line: string) => void;
}

async function googleJson(token: string, url: string, params: Record<string, string>, fetchImpl: typeof fetch): Promise<Record<string, unknown>> {
  const res = await fetchImpl(`${url}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new GoogleApiError(res.status, `GET ${url} failed: HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

async function googleText(token: string, url: string, params: Record<string, string>, fetchImpl: typeof fetch): Promise<string> {
  const res = await fetchImpl(`${url}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new GoogleApiError(res.status, `GET ${url} failed: HTTP ${res.status}`);
  return res.text();
}

/** Gmail search accepts epoch seconds in after:/before: at second granularity
 *  (unlike YYYY/MM/DD's UTC day buckets). Both bounds overlap by a second:
 *  whether Gmail's epoch boundaries are inclusive, strict, or skewed a second
 *  from `internalDate` is not established, so the windows widen 1s and
 *  packet-sha dedupe absorbs the re-list (an idle tick re-lists the boundary
 *  second only). Reported watermarks stay exact; overlap applies to queries.
 *  shortcut: if Gmail rejects epoch queries, the list fails, the worker logs
 *  it, and the cursor holds (not silent). */
const OVERLAP_S = 1;
function gmailQuery(query: string | undefined, since: number | null, before: number): string {
  return [
    query,
    since !== null ? `after:${since - OVERLAP_S}` : null,
    before > 0 ? `before:${before + OVERLAP_S}` : null,
  ].filter(Boolean).join(" ");
}

function headerValue(payload: { headers?: { name: string; value: string }[] } | undefined, name: string): string {
  const header = payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase());
  return header?.value ?? "";
}

function textPart(payload: { body?: { data?: string }; parts?: unknown } | undefined): string {
  // Single-part messages carry the body on payload.body, not payload.parts.
  if (payload?.body?.data) return Buffer.from(payload.body.data, "base64url").toString("utf8");
  const parts = (payload?.parts ?? []) as { mimeType?: string; body?: { data?: string }; parts?: unknown }[];
  for (const part of parts) {
    if (part.mimeType === "text/plain" && part.body?.data) {
      return Buffer.from(part.body.data, "base64url").toString("utf8");
    }
    const nested = textPart(part);
    if (nested) return nested;
  }
  return "";
}

export async function collectGmail(
  sa: ServiceAccount,
  mailboxes: GoogleMailbox[],
  cursor: GoogleCursor,
  deps: CollectDeps,
): Promise<{ items: SourceItem[]; cursor: Record<string, number>; drains: Record<string, GmailDrain>; failed: number; skipped: number }> {
  const items: SourceItem[] = [];
  const next: Record<string, number> = { ...(cursor.gmail ?? {}) };
  const drains: Record<string, GmailDrain> = { ...(cursor.gmailDrains ?? {}) };
  const now = Math.floor(Date.now() / 1000);
  let failed = 0;
  for (const mb of mailboxes) {
    const prev = typeof next[mb.email] === "number" ? next[mb.email] : null;
    const prior = drains[mb.email];
    // First run without a query: only mail arriving from now on (no
    // whole-mailbox firehose). First run with a query: run the query once.
    // A resumed drain carries the pre-drain floor established when it began.
    // Old-shape drains may lack `since`: mark the floor unknown so a rejected
    // token fails the mailbox visibly instead of re-listing without a lower
    // bound (a floorless fallback could re-sweep the whole pre-source mailbox).
    const sinceKnown = !prior || prior.since !== undefined;
    const since = prior ? (prior.since ?? null) : (prev ?? (mb.query ? null : now));
    // Domain-wide delegation: impersonate the named mailbox for its token.
    const token = await serviceAccountToken(sa, [GMAIL_SCOPE], deps.fetchImpl, mb.email);
    // newest survives across capped ticks in the drain so completion cannot
    // fall back to the provisional watermark it wrote at cap time.
    let newest = Math.max(prior?.newest ?? 0, prev ?? 0);
    let oldest = prior?.oldest ?? 0;
    let mbFailed = 0;
    // Gmail lists newest-first, so a date watermark alone re-fetches the
    // newest page forever and never reaches a deeper backlog: a capped tick
    // stores the drain and the next tick resumes with the exact same request
    // (Gmail ties page tokens to the request that issued them).
    let drain: GmailDrain | undefined = prior;
    let q = drain?.q ?? gmailQuery(mb.query, since, 0);
    let pageToken: string | undefined = drain?.pageToken;
    let page = 0;
    let listFailed = false;
    for (; page < MAX_PAGES_PER_TICK; page++) {
      let res: Record<string, unknown>;
      try {
        res = await googleJson(
          token,
          `${GMAIL_API}/users/${encodeURIComponent(mb.email)}/messages`,
          { q, maxResults: String(PAGE_SIZE), ...(pageToken ? { pageToken } : {}) },
          deps.fetchImpl,
        );
      } catch (error) {
        if (drain && pageToken && sinceKnown) {
          // Continuation token expired/rejected: re-list the exact unprocessed
          // window (older than everything already seen, no older than the
          // pre-drain floor) without the dead token. Keeping `prior` in the
          // map until progress commits means a failing fallback retries cleanly.
          deps.log(`gmail: ${mb.email} continuation token rejected — falling back to unprocessed window`);
          drain = undefined;
          q = gmailQuery(mb.query, since, oldest);
          pageToken = undefined;
          page--; // retry without the token; do not consume page budget
          continue;
        }
        mbFailed++;
        listFailed = true;
        deps.log(`gmail: list failed for ${mb.email}: ${error instanceof Error ? error.message : String(error)}`);
        break;
      }
      const messages = (res.messages ?? []) as { id: string }[];
      for (const m of messages) {
        try {
          const msg = (await googleJson(
            token,
            `${GMAIL_API}/users/${encodeURIComponent(mb.email)}/messages/${m.id}`,
            { format: "full" },
            deps.fetchImpl,
          )) as { internalDate?: string; snippet?: string; payload?: { headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: unknown } };
          const body = textPart(msg.payload) || msg.snippet || "";
          const text =
            `From: ${headerValue(msg.payload, "From")}\n` +
            `To: ${headerValue(msg.payload, "To")}\n` +
            `Subject: ${headerValue(msg.payload, "Subject")}\n` +
            `Date: ${headerValue(msg.payload, "Date")}\n\n${body}`.slice(0, ITEM_MAX_CHARS);
          items.push({ text, ref: `gmail:${mb.email}:${m.id}`, ...(mb.entity ? { entity: mb.entity } : {}) });
          const ts = msg.internalDate ? Math.floor(Number(msg.internalDate) / 1000) : 0;
          if (ts > newest) newest = ts;
          if (ts > 0 && (oldest === 0 || ts < oldest)) oldest = ts;
        } catch (error) {
          mbFailed++;
          deps.log(`gmail: skip message ${mb.email}/${m.id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (typeof res.nextPageToken !== "string") {
        pageToken = undefined;
        break;
      }
      pageToken = res.nextPageToken;
    }
    const capped = page >= MAX_PAGES_PER_TICK;
    if (mbFailed > 0 || listFailed) {
      // Hold the cursor: failed messages/pages retry next tick (an in-flight
      // drain, if any, is kept so the backlog resume continues).
      failed += mbFailed;
    } else if (capped && pageToken) {
      drains[mb.email] = { q, pageToken, newest, oldest, since }; // resume exact request next tick
      next[mb.email] = newest; // provisional watermark during drain
    } else {
      delete drains[mb.email];
      const watermark = Math.max(prior?.newest ?? 0, newest, prev ?? 0);
      if (watermark > 0) {
        next[mb.email] = watermark;
      } else if (prev !== null) {
        next[mb.email] = prev;
      } else if (!mb.query) {
        next[mb.email] = now;
      }
    }
    // else: first run, query, nothing found — leave the cursor absent so the
    // query is retried next tick.
  }
  return { items, cursor: next, drains, failed, skipped: 0 };
}

export async function collectDrive(
  sa: ServiceAccount,
  folders: { id: string }[],
  cursor: GoogleCursor,
  deps: CollectDeps,
): Promise<{ items: SourceItem[]; cursor: Record<string, string>; failed: number; skipped: number }> {
  const items: SourceItem[] = [];
  const next: Record<string, string> = { ...(cursor.drive ?? {}) };
  const token = await serviceAccountToken(sa, [DRIVE_SCOPE], deps.fetchImpl);
  let skipped = 0;
  let failed = 0;
  for (const folder of folders) {
    const prev = typeof next[folder.id] === "string" ? next[folder.id] : null;
    // `>=` (not `>`): files sharing the cursor timestamp must be re-listed
    // (sha-deduped) instead of silently skipped past a page cap. Drive lists
    // ascending (orderBy default), so a capped pass still drains on the next
    // tick without a continuation token.
    // shortcut: files sharing the cursor timestamp beyond the page cap still
    // wedge under stable ordering; a (timestamp, id) pair cursor if it bites.
    const q =
      `'${folder.id}' in parents and trashed = false` + (prev ? ` and modifiedTime >= '${prev}'` : "");
    let newest = prev ?? "";
    let folderFailed = 0;
    let pageToken: string | undefined;
    let listFailed = false;
    for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
      let res: Record<string, unknown>;
      try {
        res = await googleJson(
          token,
          `${DRIVE_API}/files`,
          {
            q,
            corpora: "allDrives",
            includeItemsFromAllDrives: "true",
            supportsAllDrives: "true",
            orderBy: "modifiedTime",
            pageSize: String(PAGE_SIZE),
            fields: "nextPageToken,files(id,name,mimeType,modifiedTime)",
            ...(pageToken ? { pageToken } : {}),
          },
          deps.fetchImpl,
        );
      } catch (error) {
        folderFailed++;
        listFailed = true;
        deps.log(`drive: list failed for folder ${folder.id}: ${error instanceof Error ? error.message : String(error)}`);
        break;
      }
      const files = (res.files ?? []) as { id: string; name: string; mimeType: string; modifiedTime: string }[];
      for (const file of files) {
        try {
          // Docs count iff they live in a configured folder (spec §C2); export
          // as plain text. Other types are out of scope for v1.
          const content =
            file.mimeType === "application/vnd.google-apps.document"
              ? await googleText(token, `${DRIVE_API}/files/${file.id}/export`, { mimeType: "text/plain" }, deps.fetchImpl)
              : file.mimeType === "text/plain"
                ? await googleText(token, `${DRIVE_API}/files/${file.id}`, { alt: "media" }, deps.fetchImpl)
                : null;
          if (content === null) {
            // Intentionally out of scope: skip, but advance past it so a
            // folder of unsupported types does not wedge the cursor.
            skipped++;
            if (file.modifiedTime > newest) newest = file.modifiedTime;
            continue;
          }
          items.push({
            text: `Doc: ${file.name}\nModified: ${file.modifiedTime}\n\n${content}`.slice(0, ITEM_MAX_CHARS),
            ref: `drive:${file.id}`,
          });
          if (file.modifiedTime > newest) newest = file.modifiedTime;
        } catch (error) {
          folderFailed++;
          deps.log(`drive: skip file ${file.id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (typeof res.nextPageToken !== "string") break;
      pageToken = res.nextPageToken;
    }
    // A failed export or list holds the folder cursor (retry next tick); an
    // intentional skip never does.
    if (folderFailed === 0 && newest) next[folder.id] = newest;
    failed += folderFailed;
  }
  return { items, cursor: next, failed, skipped };
}

export async function collectChat(
  sa: ServiceAccount,
  spaces: { name: string }[],
  cursor: GoogleCursor,
  deps: CollectDeps,
  subject?: string, // DWD impersonation: Chat access comes from a member user
): Promise<{ items: SourceItem[]; cursor: Record<string, string>; failed: number; skipped: number }> {
  const items: SourceItem[] = [];
  const next: Record<string, string> = { ...(cursor.chat ?? {}) };
  const token = await serviceAccountToken(sa, CHAT_SCOPES, deps.fetchImpl, subject);
  // spaces.list paginates; a configured space beyond page 1 must still be found.
  const available = new Set<string>();
  let spToken: string | undefined;
  for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
    const res = await googleJson(token, `${CHAT_API}/spaces`, { pageSize: "200", ...(spToken ? { pageToken: spToken } : {}) }, deps.fetchImpl);
    for (const s of (res.spaces ?? []) as { name: string }[]) available.add(s.name);
    if (typeof res.nextPageToken !== "string") break;
    spToken = res.nextPageToken;
    if (page === MAX_PAGES_PER_TICK - 1) {
      deps.log(`chat: spaces.list capped at ${MAX_PAGES_PER_TICK} pages — spaces beyond page ${MAX_PAGES_PER_TICK} may be skipped`);
    }
  }
  let skipped = 0;
  let failed = 0;
  for (const space of spaces) {
    if (!available.has(space.name)) {
      deps.log(`chat: space ${space.name} not visible to the service account — skipped`);
      skipped++;
      continue;
    }
    try {
      const prev = typeof next[space.name] === "string" ? next[space.name] : null;
      // Server-side incremental: createTime filter + ascending order, so the
      // cursor is an ISO timestamp and message names stay opaque. `>=` (not
      // `>`) so messages sharing the cursor timestamp are re-listed
      // (sha-deduped) instead of silently skipped.
      // shortcut: messages sharing the exact cursor createTime beyond the page
      // cap still wedge under stable ascending order; a (createTime, name) pair
      // cursor if it bites.
      const params: Record<string, string> = {
        pageSize: String(PAGE_SIZE),
        orderBy: "createTime asc",
        fields: "nextPageToken,messages(name,text,argumentText,createTime)",
        ...(prev ? { filter: `createTime >= "${prev}"` } : {}),
      };
      let newest = prev ?? "";
      let pageToken: string | undefined;
      for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
        const list = await googleJson(
          token,
          `${CHAT_API}/${space.name}/messages`,
          { ...params, ...(pageToken ? { pageToken } : {}) },
          deps.fetchImpl,
        );
        const messages = (list.messages ?? []) as { name: string; text?: string; argumentText?: string; createTime?: string }[];
        for (const message of messages) {
          const created = message.createTime ?? "";
          const text = message.text || message.argumentText || "";
          if (!created || !text.trim()) continue;
          items.push({ text: `Chat ${space.name}: ${text}`.slice(0, ITEM_MAX_CHARS), ref: message.name });
          if (created > newest) newest = created;
        }
        if (typeof list.nextPageToken !== "string") break;
        pageToken = list.nextPageToken;
      }
      if (newest) next[space.name] = newest;
    } catch (error) {
      failed++;
      deps.log(`chat: space ${space.name} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { items, cursor: next, failed, skipped };
}

export const googleAdapter: Adapter = {
  type: "google",
  parseConfig(raw: unknown): Record<string, unknown> {
    const config = parseGoogleConfig(raw);
    return {
      mailboxes: config.mailboxes,
      folders: config.folders,
      spaces: config.spaces,
      ...(config.chatSubject ? { chatSubject: config.chatSubject } : {}),
    };
  },
  async collect(row: SourceRow, deps: AdapterDeps, secret?: string): Promise<CollectResult> {
    if (!secret) {
      throw new SourceConfigError(
        `google source ${row.id} has no secret name — store the service account key (npm run sources -- store-key) and set --secret`,
      );
    }
    const sa = parseServiceAccount(secret);
    const config = parseGoogleConfig(row.config);
    const cursor = (row.cursor ?? {}) as GoogleCursor;
    const collectDeps: CollectDeps = { fetchImpl: deps.fetchImpl ?? fetch, log: deps.log };
    const items: SourceItem[] = [];
    let skipped = 0;
    let failed = 0;
    // One broken scope must not discard healthy ones or starve them: isolate
    // each section; a throwing section keeps its previous cursor (held).
    const next: Record<string, unknown> = { ...cursor };
    if (config.mailboxes.length > 0) {
      try {
        const r = await collectGmail(sa, config.mailboxes, cursor, collectDeps);
        items.push(...r.items);
        skipped += r.skipped;
        failed += r.failed;
        next.gmail = r.cursor;
        if (Object.keys(r.drains).length > 0) next.gmailDrains = r.drains;
        else delete next.gmailDrains;
      } catch (error) {
        failed++;
        deps.log(`google: gmail section failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (config.folders.length > 0) {
      try {
        const r = await collectDrive(sa, config.folders, cursor, collectDeps);
        items.push(...r.items);
        skipped += r.skipped;
        failed += r.failed;
        next.drive = r.cursor;
      } catch (error) {
        failed++;
        deps.log(`google: drive section failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (config.spaces.length > 0) {
      try {
        const r = await collectChat(sa, config.spaces, cursor, collectDeps, config.chatSubject);
        items.push(...r.items);
        skipped += r.skipped;
        failed += r.failed;
        next.chat = r.cursor;
      } catch (error) {
        failed++;
        deps.log(`google: chat section failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { items, cursor: next, skipped, failed };
  },
  entityRefs(config: Record<string, unknown>): string[] {
    return parseGoogleConfig(config).mailboxes.map((m) => m.entity).filter((e): e is string => Boolean(e));
  },
};

export interface GoogleMailbox {
  email: string;
  /** Per-mailbox entity override (spec §C2: each mailbox maps to an entity). */
  entity?: string;
  /** Optional label/query filter; also the difference between "query once"
   *  and "new mail only" first-run semantics. */
  query?: string;
}

export interface GoogleConfig {
  mailboxes: GoogleMailbox[];
  folders: { id: string }[];
  spaces: { name: string }[];
  /** DWD impersonation subject for Chat: the user whose space membership
   *  grants access (a bare service account is not a member of any space).
   *  Gmail impersonates per-mailbox; Drive access comes from folder sharing. */
  chatSubject?: string;
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SPACE_RE = /^spaces\/[^/\s]+$/;

function objectList(value: unknown, field: string): Record<string, unknown>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new SourceConfigError(`google config: ${field} must be an array`);
  return value.map((item, i) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new SourceConfigError(`google config: ${field}[${i}] must be an object`);
    }
    return item as Record<string, unknown>;
  });
}

function rejectUnknownKeys(item: Record<string, unknown>, field: string, allowed: string[]): void {
  for (const key of Object.keys(item)) {
    if (!allowed.includes(key)) throw new SourceConfigError(`google config: ${field} has unknown key "${key}"`);
  }
}

export function parseGoogleConfig(raw: unknown): GoogleConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SourceConfigError("google config must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  rejectUnknownKeys(obj, "root", ["mailboxes", "folders", "spaces", "chatSubject"]);
  if (obj.chatSubject !== undefined && (typeof obj.chatSubject !== "string" || !EMAIL_RE.test(obj.chatSubject))) {
    throw new SourceConfigError("google config: chatSubject must be an email address");
  }
  const mailboxes: GoogleMailbox[] = objectList(obj.mailboxes, "mailboxes").map((m, i) => {
    rejectUnknownKeys(m, `mailboxes[${i}]`, ["email", "entity", "query"]);
    const email = m.email;
    if (typeof email !== "string" || !EMAIL_RE.test(email)) {
      throw new SourceConfigError(`google config: mailboxes[${i}].email must be an email address`);
    }
    if (m.entity !== undefined && (typeof m.entity !== "string" || !m.entity.trim())) {
      throw new SourceConfigError(`google config: mailboxes[${i}].entity must be a non-empty string`);
    }
    if (m.query !== undefined && (typeof m.query !== "string" || m.query.length > 500)) {
      throw new SourceConfigError(`google config: mailboxes[${i}].query must be a string of at most 500 characters`);
    }
    return {
      email: email.toLowerCase(),
      ...(m.entity ? { entity: (m.entity as string).trim().toLowerCase() } : {}),
      ...(m.query ? { query: m.query as string } : {}),
    };
  });
  const folders = objectList(obj.folders, "folders").map((f, i) => {
    rejectUnknownKeys(f, `folders[${i}]`, ["id"]);
    if (typeof f.id !== "string" || !f.id.trim() || f.id.length > 200) {
      throw new SourceConfigError(`google config: folders[${i}].id must be a non-empty string (at most 200 chars)`);
    }
    return { id: f.id.trim() };
  });
  const spaces = objectList(obj.spaces, "spaces").map((s, i) => {
    rejectUnknownKeys(s, `spaces[${i}]`, ["name"]);
    if (typeof s.name !== "string" || !SPACE_RE.test(s.name)) {
      throw new SourceConfigError(`google config: spaces[${i}].name must look like "spaces/xxxxxxxx"`);
    }
    return { name: s.name };
  });
  return {
    mailboxes,
    folders,
    spaces,
    ...(obj.chatSubject ? { chatSubject: (obj.chatSubject as string).toLowerCase() } : {}),
  };
}