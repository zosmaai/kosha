import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  collectChat,
  collectDrive,
  collectGmail,
  googleAdapter,
  GoogleAuthError,
  ITEM_MAX_CHARS,
  parseGoogleConfig,
  parseServiceAccount,
  serviceAccountJwt,
  serviceAccountToken,
  TOKEN_URI,
  type GoogleCursor,
  type ServiceAccount,
} from "../src/google";
import { SourceConfigError, type SourceRow } from "../src/sources";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const sa: ServiceAccount = { clientEmail: "bot@corp.iam.gserviceaccount.com", privateKey: privateKey as string };

function decodeJwt(jwt: string): { header: Record<string, unknown>; claims: Record<string, unknown>; signature: string } {
  const [header, claims, signature] = jwt.split(".");
  return {
    header: JSON.parse(Buffer.from(header, "base64url").toString("utf8")),
    claims: JSON.parse(Buffer.from(claims, "base64url").toString("utf8")),
    signature,
  };
}

describe("service account auth", () => {
  it("parses a well-formed key and rejects malformed ones", () => {
    expect(parseServiceAccount(JSON.stringify({ client_email: sa.clientEmail, private_key: sa.privateKey }))).toEqual(sa);
    expect(() => parseServiceAccount("not json")).toThrow(GoogleAuthError);
    expect(() => parseServiceAccount(JSON.stringify({ private_key: sa.privateKey }))).toThrow(/client_email/);
    expect(() => parseServiceAccount(JSON.stringify({ client_email: "a@b.com" }))).toThrow(/private_key/);
  });

  it("signs a verifiable RS256 JWT with iss/scope/aud/exp and optional sub", () => {
    const jwt = serviceAccountJwt(sa, ["scope-a", "scope-b"], "someone@corp.com", 1000);
    const unsigned = jwt.slice(0, jwt.lastIndexOf("."));
    const signature = jwt.slice(jwt.lastIndexOf(".") + 1);
    const { header, claims } = decodeJwt(jwt);
    expect(header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(claims).toMatchObject({ iss: sa.clientEmail, scope: "scope-a scope-b", aud: TOKEN_URI, exp: 4600, iat: 1000, sub: "someone@corp.com" });
    expect(createVerify("RSA-SHA256").update(unsigned).verify(publicKey, signature, "base64url")).toBe(true);
    // No sub when no subject is given.
    expect(decodeJwt(serviceAccountJwt(sa, ["s"], undefined, 1000)).claims.sub).toBeUndefined();
  });

  it("exchanges the assertion for an access token and fails loudly otherwise", async () => {
    // The token body is URL-encoded form data, not JSON — a local stub,
    // not tests/fakes.ts fakeFetch (which JSON-parses bodies).
    const requests: { url: string; body: URLSearchParams }[] = [];
    const impl = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: init?.body as URLSearchParams });
      return Response.json({ access_token: "tok-1" });
    }) as typeof fetch;
    expect(await serviceAccountToken(sa, ["scope-a"], impl)).toBe("tok-1");
    expect(requests[0].url).toBe(TOKEN_URI);
    expect(requests[0].body.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(decodeJwt(requests[0].body.get("assertion")!).claims.iss).toBe(sa.clientEmail);
    const failing = (async () => new Response("{}", { status: 400 })) as typeof fetch;
    await expect(serviceAccountToken(sa, ["s"], failing)).rejects.toThrow(GoogleAuthError);
  });
});

describe("parseGoogleConfig", () => {
  it("accepts the three scope lists and normalizes emails", () => {
    expect(
      parseGoogleConfig({
        mailboxes: [{ email: "Someone@Corp.com", entity: " someone ", query: "label:team" }],
        folders: [{ id: "folder-1" }],
        spaces: [{ name: "spaces/AAAA" }],
      }),
    ).toEqual({
      mailboxes: [{ email: "someone@corp.com", entity: "someone", query: "label:team" }],
      folders: [{ id: "folder-1" }],
      spaces: [{ name: "spaces/AAAA" }],
    });
  });

  it("accepts an empty config (explicit scope rule: nothing ingests)", () => {
    expect(parseGoogleConfig({})).toEqual({ mailboxes: [], folders: [], spaces: [] });
  });

  it("accepts and lowercases a chat impersonation subject", () => {
    expect(parseGoogleConfig({ chatSubject: "Someone@Corp.com" })).toMatchObject({ chatSubject: "someone@corp.com" });
    expect(() => parseGoogleConfig({ chatSubject: "not-an-email" })).toThrow(/chatSubject/);
  });

  it("rejects unknown keys and malformed entries loudly", () => {
    expect(() => parseGoogleConfig([])).toThrow(SourceConfigError);
    expect(() => parseGoogleConfig({ domains: ["corp.com"] })).toThrow(/unknown key "domains"/);
    expect(() => parseGoogleConfig({ mailboxes: [{ email: "not-an-email" }] })).toThrow(/email/i);
    expect(() => parseGoogleConfig({ mailboxes: [{ email: "a@b.c", entity: "  " }] })).toThrow(/entity/);
    expect(() => parseGoogleConfig({ mailboxes: [{ email: "a@b.c", query: "x".repeat(501) }] })).toThrow(/query/);
    expect(() => parseGoogleConfig({ folders: [{ id: "" }] })).toThrow(/id/);
    expect(() => parseGoogleConfig({ spaces: [{ name: "AAA" }] })).toThrow(/spaces\//);
    expect(() => parseGoogleConfig({ mailboxes: "no" })).toThrow(/array/);
  });
});

function response(body: unknown, init?: { status?: number; text?: string }): Response {
  if (init?.text !== undefined) {
    return new Response(init.text, { status: init.status ?? 200, headers: { "content-type": "text/plain" } });
  }
  return Response.json(body, { status: init?.status ?? 200 });
}

/** Routes fetches by URL substring; records every URL for assertions.
 *  Needles are substrings: use `messages?` (not `messages`) so full-message
 *  URLs (`/messages/{id}?format=full`) never match the list route. */
function routingFetch(routes: [string, (url: URL, init?: RequestInit) => Response | Promise<Response>][]): {
  impl: typeof fetch;
  urls: string[];
} {
  const urls: string[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    urls.push(url.toString());
    for (const [needle, handler] of routes) {
      if (url.toString().includes(needle)) return handler(url, init);
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  return { impl, urls };
}

const tokenRoute: [string, () => Response] = ["oauth2.googleapis.com", () => response({ access_token: "tok" })];

/** A Gmail list fake with real query semantics: newest-first, 100/page,
 *  page tokens bound to the query that issued them, epoch `after:` strictly
 *  newer and `before:` strictly older by default; `inclusive: true` flips the
 *  epoch bounds to >= / <= (Gmail's exact boundary semantics are unverified,
 *  so both are tested). Day-granular `after:` stays inclusive from UTC
 *  midnight so the old date-bucket bug still reproduces. */
function gmailStoreFetch(store: { id: string; ts: number }[], opts: { rejectOffsetOnce?: number; inclusive?: boolean } = {}) {
  const pages = new Map<string, { q: string; offset: number }>();
  const stats = { listCalls: 0, fullCalls: 0 };
  let tokenSeq = 0;
  let rejectedOffset = false;
  const dayStart = (date: string) => Date.parse(date.replace(/\//g, "-") + "T00:00:00Z") / 1000;
  const impl = (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.host === "oauth2.googleapis.com") return response({ access_token: "tok" });
    if (url.pathname.endsWith("/messages")) {
      stats.listCalls++;
      const q = url.searchParams.get("q") ?? "";
      const pageToken = url.searchParams.get("pageToken");
      let offset = 0;
      if (pageToken) {
        const issued = pages.get(pageToken);
        if (!issued || issued.q !== q) return response({ error: { code: 400 } }, { status: 400 });
        if (opts.rejectOffsetOnce !== undefined && issued.offset === opts.rejectOffsetOnce && !rejectedOffset) {
          rejectedOffset = true;
          return response({ error: { code: 400 } }, { status: 400 });
        }
        offset = issued.offset;
      }
      let matches = [...store].sort((a, b) => b.ts - a.ts);
      const after = q.match(/\bafter:([^\s]+)/)?.[1];
      if (after) {
        matches = /^\d+$/.test(after)
          ? matches.filter((m) => (opts.inclusive ? m.ts >= Number(after) : m.ts > Number(after)))
          : matches.filter((m) => m.ts >= dayStart(after));
      }
      const before = q.match(/\bbefore:([^\s]+)/)?.[1];
      if (before) {
        matches = /^\d+$/.test(before)
          ? matches.filter((m) => (opts.inclusive ? m.ts <= Number(before) : m.ts < Number(before)))
          : matches.filter((m) => m.ts < dayStart(before));
      }
      const slice = matches.slice(offset, offset + 100);
      let nextPageToken: string | undefined;
      if (offset + 100 < matches.length) {
        nextPageToken = `t${++tokenSeq}`;
        pages.set(nextPageToken, { q, offset: offset + 100 });
      }
      return response({ messages: slice.map((m) => ({ id: m.id })), ...(nextPageToken ? { nextPageToken } : {}) });
    }
    if (url.pathname.includes("/messages/") && url.searchParams.get("format") === "full") {
      stats.fullCalls++;
      const id = url.pathname.split("/").pop() ?? "";
      const m = store.find((x) => x.id === id);
      return response({ id, internalDate: String((m?.ts ?? 0) * 1000), snippet: "snippet", payload: { headers: [], parts: [] } });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  return { impl, stats };
}

describe("collectGmail", () => {
  const message = {
    id: "m1",
    internalDate: "1700000000000",
    snippet: "snippet text",
    payload: {
      headers: [
        { name: "From", value: "a@corp.com" },
        { name: "To", value: "b@corp.com" },
        { name: "Subject", value: "Quarter close" },
        { name: "Date", value: "Mon, 01 Jan 2024" },
      ],
      parts: [{ mimeType: "text/plain", body: { data: Buffer.from("the body").toString("base64url") } }],
    },
  };

  it("lists with after:/query, fetches full messages, maps entity overrides, truncates", async () => {
    const { impl, urls } = routingFetch([
      tokenRoute,
      ["messages?", (url) => response(url.searchParams.has("pageToken") ? { messages: [] } : { messages: [{ id: "m1" }] })],
      ["format=full", () => response(message)],
    ]);
    // Normalization lives in parseGoogleConfig, not the collector: pass the
    // normalized entity here.
    const result = await collectGmail(sa, [{ email: "someone@corp.com", entity: "someone", query: "label:team" }], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ ref: "gmail:someone@corp.com:m1", entity: "someone", text: expect.stringContaining("Subject: Quarter close") });
    expect(result.items[0].text).toContain("the body");
    const listUrl = urls.find((u) => u.includes("/messages?"))!;
    expect(listUrl).toContain("q=label%3Ateam");
    // First run WITH a query: no after: filter (query runs once).
    expect(decodeURIComponent(listUrl)).not.toContain("after:");
    expect(result.cursor).toEqual({ "someone@corp.com": 1700000000 });
  });

  it("first run WITHOUT a query ingests nothing (cursor = now) — no firehose", async () => {
    let listed = 0;
    const { impl } = routingFetch([
      tokenRoute,
      ["messages", (url) => {
        listed++;
        expect(decodeURIComponent(url.toString())).toMatch(/after:\d+/);
        return response({ messages: [] });
      }],
    ]);
    const before = Math.floor(Date.now() / 1000);
    const result = await collectGmail(sa, [{ email: "someone@corp.com" }], {}, { fetchImpl: impl, log: () => {} });
    expect(listed).toBe(1);
    expect(result.items).toHaveLength(0);
    expect(result.cursor["someone@corp.com"]).toBeGreaterThanOrEqual(before);
  });

  it("an existing cursor adds after: and keeps the watermark when nothing newer arrives", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["messages", (url) => {
        expect(decodeURIComponent(url.toString())).toContain("after:1700000000");
        return response({ messages: [{ id: "m1" }] });
      }],
      ["format=full", () => response({ ...message, internalDate: "1690000000000" })],
    ]);
    const result = await collectGmail(
      sa,
      [{ email: "someone@corp.com" }],
      { gmail: { "someone@corp.com": 1700000000 } } satisfies GoogleCursor,
      { fetchImpl: impl, log: () => {} },
    );
    expect(result.cursor["someone@corp.com"]).toBe(1700000000);
  });

  it("caps at 5 pages per tick per mailbox", async () => {
    let pages = 0;
    const { impl } = routingFetch([
      tokenRoute,
      ["messages?", () => {
        pages++;
        return pages <= 5
          ? response({ messages: [{ id: `m${pages}` }], nextPageToken: `p${pages + 1}` })
          : response({ messages: [] });
      }],
      ["format=full", () => response(message)],
    ]);
    const result = await collectGmail(sa, [{ email: "a@b.c" }], {}, { fetchImpl: impl, log: () => {} });
    expect(pages).toBe(5);
    expect(result.items).toHaveLength(5);
  });

  it("falls back to snippet when no text/plain part exists", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["messages?", () => response({ messages: [{ id: "m1" }] })],
      ["format=full", () => response({ ...message, payload: { headers: message.payload.headers, parts: [] } })],
    ]);
    const result = await collectGmail(sa, [{ email: "a@b.c" }], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items[0].text).toContain("snippet text");
  });

  it("a >5-page backlog is capped; the drain stores newest as provisional watermark and resumes with token", async () => {
    let pages = 0;
    const tsById: Record<string, string> = {
      m1: "1700000000000",
      m2: "1690000000000",
      m3: "1680000000000",
      m4: "1670000000000",
      m5: "1660000000000",
    };
    const { impl } = routingFetch([
      tokenRoute,
      ["messages?", () => {
        pages++;
        return response({ messages: [{ id: `m${pages}` }], nextPageToken: `p${pages + 1}` });
      }],
      ["format=full", (url) => response({ ...message, internalDate: tsById[url.pathname.split("/").pop() ?? ""] ?? message.internalDate })],
    ]);
    const result = await collectGmail(sa, [{ email: "a@b.c" }], {}, { fetchImpl: impl, log: () => {} });
    expect(pages).toBe(5);
    expect(result.items).toHaveLength(5);
    expect(result.failed).toBe(0);
    // Capped: the cursor lands on the newest message (not the oldest) so the
    // next tick's query does not re-fetch the backlog; the continuation is
    // stored and the next tick resumes the drain with the exact same request.
    expect(result.cursor["a@b.c"]).toBe(1700000000);
    expect(result.drains["a@b.c"]).toMatchObject({ pageToken: "p6", newest: 1700000000, oldest: 1660000000 });
  });

  it("resumes a capped backlog with the stored token, drains, and a further tick fetches nothing", async () => {
    // 600 messages, 100 per page, 5-page cap: tick 1 ingests the newest 500
    // and stores the continuation; tick 2 resumes the same request and gets
    // the remaining 100; tick 3 lists with the completed watermark and must
    // fetch neither items nor full messages (the old watermark pinned the
    // newest window and re-fetched 500 every other tick forever).
    const store = Array.from({ length: 600 }, (_, k) => ({ id: `m${k + 1}`, ts: 1700000000 - k }));
    const { impl, stats } = gmailStoreFetch(store);
    const deps = { fetchImpl: impl, log: () => {} };
    const mailboxes = [{ email: "a@b.c", query: "label:team" }];
    const tick1 = await collectGmail(sa, mailboxes, {}, deps);
    expect(tick1.items).toHaveLength(500);
    expect(tick1.cursor["a@b.c"]).toBe(1700000000);
    expect(tick1.drains["a@b.c"]?.pageToken).toBeTruthy();
    // Tick 2 resumes the stored drain: same query, stored token, the rest.
    const tick2 = await collectGmail(
      sa,
      mailboxes,
      { gmail: tick1.cursor, gmailDrains: tick1.drains } satisfies GoogleCursor,
      deps,
    );
    expect(tick2.items).toHaveLength(100);
    expect(tick2.drains["a@b.c"]).toBeUndefined(); // drained
    const refs = new Set([...tick1.items, ...tick2.items].map((i) => i.ref));
    expect(refs.size).toBe(600); // no gaps, no duplicates
    expect(tick2.cursor["a@b.c"]).toBe(1700000000); // newest survives the drain
    expect(stats.fullCalls).toBe(600);
    const listsAfterTick2 = stats.listCalls;
    const fullAfterTick2 = stats.fullCalls;
    // Idle tick: the 1s query overlap re-lists only the boundary second
    // (ts >= newest-1 → the single message at `newest`), re-fetched once and
    // sha-dedupe-absorbed downstream — not the 500-message backlog window.
    const tick3 = await collectGmail(
      sa,
      mailboxes,
      { gmail: tick2.cursor, gmailDrains: tick2.drains } satisfies GoogleCursor,
      deps,
    );
    expect(tick3.items).toHaveLength(1);
    expect(refs.has(tick3.items[0].ref)).toBe(true);
    expect(tick3.drains["a@b.c"]).toBeUndefined();
    expect(stats.fullCalls).toBe(fullAfterTick2 + 1);
    expect(stats.listCalls).toBe(listsAfterTick2 + 1);
    expect(tick3.cursor["a@b.c"]).toBe(1700000000);
  });

  it("converges under boundary-inclusive epoch semantics (overlap absorbs ties)", async () => {
    // Same 600-message drain, but the fake treats epoch after:/before: as
    // inclusive. Without the 1s overlap, inclusive bounds would either loop
    // (watermark second re-listed forever) or drop tied messages; with it,
    // every ref is ingested once and idle ticks re-list only the boundary.
    const store = Array.from({ length: 600 }, (_, k) => ({ id: `m${k + 1}`, ts: 1700000000 - k }));
    const { impl, stats } = gmailStoreFetch(store, { inclusive: true });
    const deps = { fetchImpl: impl, log: () => {} };
    const mailboxes = [{ email: "a@b.c", query: "label:team" }];
    const tick1 = await collectGmail(sa, mailboxes, {}, deps);
    const tick2 = await collectGmail(
      sa,
      mailboxes,
      { gmail: tick1.cursor, gmailDrains: tick1.drains } satisfies GoogleCursor,
      deps,
    );
    expect(tick2.drains["a@b.c"]).toBeUndefined();
    const refs = new Set([...tick1.items, ...tick2.items].map((i) => i.ref));
    expect(refs.size).toBe(600); // no gaps under inclusive bounds
    const tick3 = await collectGmail(
      sa,
      mailboxes,
      { gmail: tick2.cursor, gmailDrains: tick2.drains } satisfies GoogleCursor,
      deps,
    );
    // Boundary-inclusive idle tick: re-lists the two messages at/above the
    // overlap floor, all already ingested (deduped downstream), no drain.
    expect(tick3.items.length).toBeGreaterThan(0);
    for (const item of tick3.items) expect(refs.has(item.ref)).toBe(true);
    expect(tick3.drains["a@b.c"]).toBeUndefined();
    expect(tick3.cursor["a@b.c"]).toBe(1700000000);
    const fullAfterTick3 = stats.fullCalls;
    const tick4 = await collectGmail(
      sa,
      mailboxes,
      { gmail: tick3.cursor, gmailDrains: tick3.drains } satisfies GoogleCursor,
      deps,
    );
    expect(stats.fullCalls).toBe(fullAfterTick3 + tick4.items.length); // bounded re-list, no backlog sweep
    expect(tick4.drains["a@b.c"]).toBeUndefined();
  });

  it("a rejected continuation token falls back to the older unprocessed window (no lost backlog)", async () => {
    // 600 messages over 50 days above a pre-drain watermark, plus older mail
    // that must stay out. Tick 1 caps at 500; tick 2's continuation token is
    // rejected once and the fallback must re-list only the pre-drain floor →
    // oldest boundary, reaching every remaining message.
    const step = Math.floor((50 * 86400) / 600);
    const base = 1_800_000_000;
    const prev = base - 600 * step - 3600;
    const targets = Array.from({ length: 600 }, (_, k) => ({ id: `m${k + 1}`, ts: base - k * step }));
    const older = Array.from({ length: 20 }, (_, k) => ({ id: `old${k + 1}`, ts: prev - 3600 * (k + 1) }));
    const { impl, stats } = gmailStoreFetch([...targets, ...older], { rejectOffsetOnce: 500 });
    const logs: string[] = [];
    const deps = { fetchImpl: impl, log: (line: string) => logs.push(line) };
    const mailboxes = [{ email: "a@b.c", query: "label:team" }];
    const tick1 = await collectGmail(sa, mailboxes, { gmail: { "a@b.c": prev } } satisfies GoogleCursor, deps);
    expect(tick1.items).toHaveLength(500);
    expect(tick1.drains["a@b.c"]).toMatchObject({ newest: base, since: prev });
    const tick2 = await collectGmail(
      sa,
      mailboxes,
      { gmail: tick1.cursor, gmailDrains: tick1.drains } satisfies GoogleCursor,
      deps,
    );
    // 101 = the 100 remaining targets + the boundary message at `oldest`
    // (the 1s `before:` overlap re-lists it; sha-dedupe absorbs it).
    expect(tick2.items).toHaveLength(101);
    expect(tick2.drains["a@b.c"]).toBeUndefined();
    expect(tick2.cursor["a@b.c"]).toBe(base);
    expect(logs.join("\n")).toContain("continuation token rejected");
    const refs = new Set([...tick1.items, ...tick2.items].map((i) => i.ref));
    for (const { id } of targets) expect(refs.has(`gmail:a@b.c:${id}`)).toBe(true);
    expect(refs.size).toBe(600); // every target, and no mail older than the pre-drain floor
    expect(stats.fullCalls).toBe(601);
  });

  it("a per-message fetch failure counts as failed and holds the cursor", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["messages?", () => response({ messages: [{ id: "m1" }, { id: "m2" }] })],
      ["format=full", (url) => (url.pathname.endsWith("/m1") ? response({ error: { code: 500 } }, { status: 500 }) : response(message))],
    ]);
    const result = await collectGmail(
      sa,
      [{ email: "a@b.c" }],
      { gmail: { "a@b.c": 100 } } satisfies GoogleCursor,
      { fetchImpl: impl, log: () => {} },
    );
    expect(result.failed).toBe(1);
    expect(result.cursor["a@b.c"]).toBe(100); // held, not advanced past the failure
  });

  it("reads single-part text/plain bodies (payload.body.data)", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["messages?", () => response({ messages: [{ id: "m1" }] })],
      ["format=full", () => response({ ...message, payload: { headers: message.payload.headers, body: { data: Buffer.from("single part body").toString("base64url") } } })],
    ]);
    const result = await collectGmail(sa, [{ email: "a@b.c" }], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items[0].text).toContain("single part body");
  });
});

describe("collectDrive", () => {
  const file = { id: "f1", name: "Playbook", mimeType: "application/vnd.google-apps.document", modifiedTime: "2024-01-01T00:00:00Z" };

  it("lists folder members (allDrives), exports Docs as text, skips other types", async () => {
    const { impl, urls } = routingFetch([
      tokenRoute,
      ["/files?", (url) => {
        expect(url.searchParams.get("q")).toContain("'folder-1' in parents");
        expect(url.searchParams.get("corpora")).toBe("allDrives");
        return response({ files: [file, { id: "f2", name: "pic.png", mimeType: "image/png", modifiedTime: file.modifiedTime }] });
      }],
      ["/export", () => response(undefined, { text: "exported doc text" })],
    ]);
    const result = await collectDrive(sa, [{ id: "folder-1" }], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ ref: "drive:f1", text: expect.stringContaining("Doc: Playbook") });
    expect(result.items[0].text).toContain("exported doc text");
    expect(result.skipped).toBe(1);
    expect(result.cursor).toEqual({ "folder-1": "2024-01-01T00:00:00Z" });
    expect(urls.some((u) => u.includes("/export"))).toBe(true);
  });

  it("reads text/plain files directly and applies the modifiedTime cursor", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["/files?", (url) => {
        expect(url.searchParams.get("q")).toContain("modifiedTime >= '2024-01-01T00:00:00Z'");
        return response({ files: [{ id: "f3", name: "notes.txt", mimeType: "text/plain", modifiedTime: "2024-02-01T00:00:00Z" }] });
      }],
      ["alt=media", () => response(undefined, { text: "plain body" })],
    ]);
    const result = await collectDrive(
      sa,
      [{ id: "folder-1" }],
      { drive: { "folder-1": "2024-01-01T00:00:00Z" } } satisfies GoogleCursor,
      { fetchImpl: impl, log: () => {} },
    );
    expect(result.items[0].text).toContain("plain body");
    expect(result.cursor["folder-1"]).toBe("2024-02-01T00:00:00Z");
  });

  it("an export failure counts as failed and holds the cursor (not a silent skip)", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["/files?", () => response({ files: [file] })],
      ["/export", () => response({ error: { code: 403 } }, { status: 403 })],
    ]);
    const result = await collectDrive(sa, [{ id: "folder-1" }], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items).toHaveLength(0);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.cursor).toEqual({});
  });
});

describe("collectChat", () => {
  const space = { name: "spaces/AAAA" };
  // Real Chat message names are opaque resource ids; createTime is the
  // incremental key, and Message.text is a plain string.
  const msg = (name: string, createTime: string, text: string) => ({ name, text, argumentText: text, createTime });

  it("lists configured spaces only, ingests messages, sets the ISO cursor", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["/spaces?", () => response({ spaces: [space, { name: "spaces/OTHER" }] })],
      ["/messages?", () => response({ messages: [msg("spaces/AAAA/messages/AAA", "2024-01-01T00:00:00Z", "old"), msg("spaces/AAAA/messages/BBB", "2024-01-02T00:00:00Z", "new")] })],
    ]);
    const result = await collectChat(sa, [space], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({ ref: "spaces/AAAA/messages/AAA" });
    expect(result.items[0].text).toContain("old");
    expect(result.cursor).toEqual({ "spaces/AAAA": "2024-01-02T00:00:00Z" });
  });

  it("filters server-side at the ISO cursor (createTime >= prev, asc order)", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["/spaces?", () => response({ spaces: [space] })],
      ["/messages?", (url) => {
        expect(url.searchParams.get("orderBy")).toBe("createTime asc");
        expect(url.searchParams.get("filter")).toBe('createTime >= "2024-01-01T00:00:00Z"');
        return response({ messages: [msg("spaces/AAAA/messages/BBB", "2024-01-02T00:00:00Z", "new"), msg("spaces/AAAA/messages/CCC", "2024-01-03T00:00:00Z", "")] });
      }],
    ]);
    const result = await collectChat(
      sa,
      [space],
      { chat: { "spaces/AAAA": "2024-01-01T00:00:00Z" } } satisfies GoogleCursor,
      { fetchImpl: impl, log: () => {} },
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0].text).toContain("new");
  });

  it("a configured space that is not returned is logged and skipped", async () => {
    const logged: string[] = [];
    const { impl } = routingFetch([tokenRoute, ["/spaces?", () => response({ spaces: [] })]]);
    const result = await collectChat(sa, [{ name: "spaces/GONE" }], {}, { fetchImpl: impl, log: (l) => logged.push(l) });
    expect(result.items).toHaveLength(0);
    expect(logged.join("\n")).toContain("spaces/GONE");
  });

  it("isolates one failing space: healthy spaces still ingest and keep their cursor", async () => {
    const good = { name: "spaces/GOOD" };
    const bad = { name: "spaces/BAD" };
    const logged: string[] = [];
    const { impl } = routingFetch([
      tokenRoute,
      ["/spaces?", () => response({ spaces: [good, bad] })],
      ["/messages?", (url) =>
        url.pathname.includes("BAD")
          ? response({ error: { code: 403 } }, { status: 403 })
          : response({ messages: [msg("spaces/GOOD/messages/G1", "2024-01-02T00:00:00Z", "ok")] })],
    ]);
    const result = await collectChat(
      sa,
      [good, bad],
      { chat: { "spaces/GOOD": "2024-01-01T00:00:00Z" } } satisfies GoogleCursor,
      { fetchImpl: impl, log: (l) => logged.push(l) },
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0].ref).toBe("spaces/GOOD/messages/G1");
    expect(result.cursor).toEqual({ "spaces/GOOD": "2024-01-02T00:00:00Z" });
    expect(result.failed).toBe(1);
    expect(logged.join("\n")).toContain("spaces/BAD");
  });

  it("impersonates the chatSubject and paginates spaces.list to find configured spaces", async () => {
    // Token body carries sub=subject; the configured space lives on page 2.
    const bodies: URLSearchParams[] = [];
    const impl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host === "oauth2.googleapis.com") {
        bodies.push(init?.body as URLSearchParams);
        return response({ access_token: "tok" });
      }
      if (url.toString().includes("/spaces?")) {
        return url.searchParams.has("pageToken")
          ? response({ spaces: [space] })
          : response({ spaces: [{ name: "spaces/OTHER" }], nextPageToken: "sp2" });
      }
      if (url.toString().includes("/messages?")) return response({ messages: [msg("spaces/AAAA/messages/AAA", "2024-01-01T00:00:00Z", "hi")] });
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;
    const result = await collectChat(sa, [space], {}, { fetchImpl: impl, log: () => {} }, "someone@corp.com");
    expect(decodeJwt(bodies[0].get("assertion")!).claims.sub).toBe("someone@corp.com");
    expect(result.items).toHaveLength(1);
    expect(result.items[0].ref).toBe("spaces/AAAA/messages/AAA");
  });
});

describe("googleAdapter", () => {
  const row = { id: "s1", adapter: "google", entity: "someone", config: {}, secret: "google-sa", enabled: true, schedule: { mode: "on-change" as const }, cursor: {}, last_run_at: null, last_error: null } satisfies SourceRow;
  const keyJson = JSON.stringify({ client_email: "bot@corp.iam.gserviceaccount.com", private_key: sa.privateKey });
  const message = { internalDate: "1700000000000", snippet: "s", payload: { headers: [], parts: [] } };

  it("requires a stored secret name", async () => {
    await expect(
      googleAdapter.collect({ ...row, secret: null }, { db: null as never, cfg: null as never, log: () => {} }),
    ).rejects.toThrow(SourceConfigError);
  });

  it("collects the union of configured scopes into one result", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["/messages?", () => response({ messages: [] })],
      ["/files?", () => response({ files: [] })],
      ["/spaces?", () => response({ spaces: [] })],
    ]);
    const result = await googleAdapter.collect(
      { ...row, config: { mailboxes: [{ email: "a@b.c" }], folders: [{ id: "f" }], spaces: [{ name: "spaces/A" }] } },
      { db: null as never, cfg: null as never, log: () => {}, fetchImpl: impl },
      keyJson,
    );
    expect(result.items).toEqual([]);
    expect(result.cursor).toMatchObject({ gmail: { "a@b.c": expect.any(Number) } });
  });

  it("isolates a failing scope: healthy items survive, broken section's cursor holds", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["/messages?", () => response({ messages: [{ id: "m1" }] })],
      ["format=full", () => response(message)],
      ["/files?", () => response({ files: [] })],
      ["/spaces?", () => response(undefined, { status: 403 })],
    ]);
    const result = await googleAdapter.collect(
      {
        ...row,
        config: { mailboxes: [{ email: "a@b.c" }], folders: [{ id: "f" }], spaces: [{ name: "spaces/A" }] },
        cursor: { chat: { "spaces/A": "2024-01-01T00:00:00Z" } } satisfies GoogleCursor,
      },
      { db: null as never, cfg: null as never, log: () => {}, fetchImpl: impl },
      keyJson,
    );
    expect(result.items).toHaveLength(1); // gmail item survived the chat 403
    expect(result.failed).toBe(1); // the chat section failure is surfaced
    expect(result.cursor.chat).toEqual({ "spaces/A": "2024-01-01T00:00:00Z" }); // held, not advanced
    expect(result.cursor.gmail).toMatchObject({ "a@b.c": expect.any(Number) }); // healthy section advanced
  });
});