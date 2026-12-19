import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  GoogleAuthError,
  parseGoogleConfig,
  parseServiceAccount,
  serviceAccountJwt,
  serviceAccountToken,
  TOKEN_URI,
  type ServiceAccount,
} from "../src/google";
import { SourceConfigError } from "../src/sources";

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