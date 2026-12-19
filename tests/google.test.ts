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
        expect(decodeURIComponent(url.toString())).toMatch(/after:\d{4}\/\d{2}\/\d{2}/);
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
        expect(decodeURIComponent(url.toString())).toContain("after:2023/11/14");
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

  it("a >5-page backlog is capped; the cursor advances to the oldest processed message", async () => {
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
    // Capped: the cursor lands on the oldest processed message (provisional
    // watermark for the token-death fallback) and the continuation is stored
    // so the next tick resumes the drain instead of re-fetching the newest page.
    expect(result.cursor["a@b.c"]).toBe(1660000000);
    expect(result.drains["a@b.c"]?.pageToken).toBe("p6");
  });

  it("resumes a capped backlog with the stored page token and drains without gaps", async () => {
    // 600 messages, 100 per page, 5-page cap: tick 1 ingests the newest 500
    // and stores the continuation; tick 2 resumes the exact same request
    // (same q + stored token) and ingests the remaining 100.
    const tsMs = (i: number) => String((1700000000 - i) * 1000); // m1 newest … m600 oldest
    const listIds = (start: number, count: number) => Array.from({ length: count }, (_, k) => ({ id: `m${start + k}` }));
    let listCalls = 0;
    const { impl, urls } = routingFetch([
      tokenRoute,
      ["messages?", (url) => {
        listCalls++;
        // Only tick 2's resumed request carries the stored token (p6).
        return url.searchParams.get("pageToken") === "p6"
          ? response({ messages: listIds(501, 100) })
          : response({ messages: listIds((listCalls - 1) * 100 + 1, 100), nextPageToken: `p${listCalls + 1}` });
      }],
      ["format=full", (url) => {
        const i = Number(url.pathname.split("/").pop()!.slice(1));
        return response({ ...message, internalDate: tsMs(i) });
      }],
    ]);
    const deps = { fetchImpl: impl, log: () => {} };
    const tick1 = await collectGmail(sa, [{ email: "a@b.c" }], {}, deps);
    expect(tick1.items).toHaveLength(500);
    expect(tick1.drains["a@b.c"]?.pageToken).toBe("p6");
    // Tick 2 resumes the stored drain: same query, stored token, the rest.
    const tick2 = await collectGmail(
      sa,
      [{ email: "a@b.c" }],
      { gmail: tick1.cursor, gmailDrains: tick1.drains } satisfies GoogleCursor,
      deps,
    );
    expect(tick2.items).toHaveLength(100);
    const refs = new Set([...tick1.items, ...tick2.items].map((i) => i.ref));
    expect(refs.size).toBe(600); // no gaps, no duplicates
    expect(tick2.drains["a@b.c"]).toBeUndefined(); // drained
    // Nothing newer than the provisional watermark arrived: it holds.
    expect(tick2.cursor["a@b.c"]).toBe(tick1.cursor["a@b.c"]);
    // The drain resumes with the exact query that issued the token.
    const qs = urls.filter((u) => u.includes("/messages?")).map((u) => new URL(u).searchParams.get("q"));
    expect(qs).toHaveLength(6); // 5 pages + 1 resumed page
    expect(qs[5]).toBe(qs[0]);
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
  const row = { id: "s1", adapter: "google", entity: "someone", config: {}, secret: "google-sa", enabled: true, cursor: {}, last_run_at: null, last_error: null } satisfies SourceRow;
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