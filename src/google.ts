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

export interface GoogleCursor {
  gmail?: Record<string, number>;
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

/** Gmail search dates are day-granular; epoch seconds in, YYYY/MM/DD out. */
function gmailDate(epoch: number): string {
  return new Date(epoch * 1000).toISOString().slice(0, 10).replace(/-/g, "/");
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
): Promise<{ items: SourceItem[]; cursor: Record<string, number>; failed: number; skipped: number }> {
  const items: SourceItem[] = [];
  const next: Record<string, number> = { ...(cursor.gmail ?? {}) };
  const now = Math.floor(Date.now() / 1000);
  let failed = 0;
  for (const mb of mailboxes) {
    const prev = typeof next[mb.email] === "number" ? next[mb.email] : null;
    // First run without a query: only mail arriving from now on (no
    // whole-mailbox firehose). First run with a query: run the query once.
    const epoch = prev ?? (mb.query ? null : now);
    const q = [mb.query, epoch !== null ? `after:${gmailDate(epoch)}` : null].filter(Boolean).join(" ");
    // Domain-wide delegation: impersonate the named mailbox for its token.
    const token = await serviceAccountToken(sa, [GMAIL_SCOPE], deps.fetchImpl, mb.email);
    let newest = prev ?? 0;
    let oldest = 0; // oldest successfully processed internalDate (0 = none yet)
    let mbFailed = 0;
    let pageToken: string | undefined;
    let page = 0;
    for (; page < MAX_PAGES_PER_TICK; page++) {
      const res = await googleJson(
        token,
        `${GMAIL_API}/users/${encodeURIComponent(mb.email)}/messages`,
        { q, maxResults: String(PAGE_SIZE), ...(pageToken ? { pageToken } : {}) },
        deps.fetchImpl,
      );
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
      if (typeof res.nextPageToken !== "string") break;
      pageToken = res.nextPageToken;
    }
    const drained = page < MAX_PAGES_PER_TICK;
    if (mbFailed > 0) {
      // Hold the cursor: a failed message retries next tick via sha dedupe.
      failed += mbFailed;
    } else if (newest > 0) {
      // Newest-first list: a drained pass moves the cursor to the newest
      // message; a capped pass moves it to the oldest processed one so the
      // backlog drains over ticks instead of wedging behind the newest page.
      next[mb.email] = drained ? newest : oldest > 0 ? oldest : newest;
    } else if (prev !== null) {
      next[mb.email] = prev;
    } else if (!mb.query) {
      next[mb.email] = now;
    }
    // else: first run, query, nothing found — leave the cursor absent so the
    // query is retried next tick.
  }
  return { items, cursor: next, failed, skipped: 0 };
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
    const q =
      `'${folder.id}' in parents and trashed = false` + (prev ? ` and modifiedTime > '${prev}'` : "");
    let newest = prev ?? "";
    let folderFailed = 0;
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
      const res = await googleJson(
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
    // A failed export holds the folder cursor (retry next tick); an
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
): Promise<{ items: SourceItem[]; cursor: Record<string, string>; failed: number; skipped: number }> {
  const items: SourceItem[] = [];
  const next: Record<string, string> = { ...(cursor.chat ?? {}) };
  const token = await serviceAccountToken(sa, CHAT_SCOPES, deps.fetchImpl);
  const res = await googleJson(token, `${CHAT_API}/spaces`, { pageSize: "200" }, deps.fetchImpl);
  const available = new Set(((res.spaces ?? []) as { name: string }[]).map((s) => s.name));
  let skipped = 0;
  for (const space of spaces) {
    if (!available.has(space.name)) {
      deps.log(`chat: space ${space.name} not visible to the service account — skipped`);
      skipped++;
      continue;
    }
    const prev = typeof next[space.name] === "string" ? next[space.name] : null;
    // Server-side incremental: createTime filter + ascending order, so the
    // cursor is an ISO timestamp and message names stay opaque.
    const params: Record<string, string> = {
      pageSize: String(PAGE_SIZE),
      orderBy: "createTime asc",
      fields: "nextPageToken,messages(name,text,argumentText,createTime)",
      ...(prev ? { filter: `createTime > "${prev}"` } : {}),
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
  }
  return { items, cursor: next, failed: 0, skipped };
}

export const googleAdapter: Adapter = {
  type: "google",
  parseConfig(raw: unknown): Record<string, unknown> {
    const config = parseGoogleConfig(raw);
    return { mailboxes: config.mailboxes, folders: config.folders, spaces: config.spaces };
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
    const gmailCursor: Record<string, number> = {};
    const driveCursor: Record<string, string> = {};
    const chatCursor: Record<string, string> = {};
    if (config.mailboxes.length > 0) {
      const r = await collectGmail(sa, config.mailboxes, cursor, collectDeps);
      items.push(...r.items);
      skipped += r.skipped;
      failed += r.failed;
      Object.assign(gmailCursor, r.cursor);
    }
    if (config.folders.length > 0) {
      const r = await collectDrive(sa, config.folders, cursor, collectDeps);
      items.push(...r.items);
      skipped += r.skipped;
      failed += r.failed;
      Object.assign(driveCursor, r.cursor);
    }
    if (config.spaces.length > 0) {
      const r = await collectChat(sa, config.spaces, cursor, collectDeps);
      items.push(...r.items);
      skipped += r.skipped;
      failed += r.failed;
      Object.assign(chatCursor, r.cursor);
    }
    return {
      items,
      cursor: {
        ...(Object.keys(gmailCursor).length ? { gmail: { ...(cursor.gmail ?? {}), ...gmailCursor } } : {}),
        ...(Object.keys(driveCursor).length ? { drive: { ...(cursor.drive ?? {}), ...driveCursor } } : {}),
        ...(Object.keys(chatCursor).length ? { chat: { ...(cursor.chat ?? {}), ...chatCursor } } : {}),
      },
      skipped,
      failed,
    };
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
  rejectUnknownKeys(obj, "root", ["mailboxes", "folders", "spaces"]);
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
  return { mailboxes, folders, spaces };
}