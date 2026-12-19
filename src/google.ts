import { createSign } from "node:crypto";
import { SourceConfigError } from "./sources";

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