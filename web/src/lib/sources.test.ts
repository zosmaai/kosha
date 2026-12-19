import { describe, expect, it } from "vitest";
import { parseSourceInput, parseSourcePatch, isSourcesAdmin } from "./sources";
import { BadInput } from "./validate";

describe("parseSourceInput", () => {
  it("accepts a minimal create and normalizes the entity", () => {
    expect(parseSourceInput({ adapter: "google", entity: " Someone " })).toEqual({
      adapter: "google",
      entity: "someone",
      config: {},
    });
  });

  it("carries optional config, secret, enabled", () => {
    expect(
      parseSourceInput({ adapter: "google", entity: "someone", config: { mailboxes: [] }, secret: "google-sa", enabled: true }),
    ).toEqual({ adapter: "google", entity: "someone", config: { mailboxes: [] }, secret: "google-sa", enabled: true });
  });

  it("rejects malformed bodies", () => {
    expect(() => parseSourceInput(null)).toThrow(BadInput);
    expect(() => parseSourceInput({ entity: "someone" })).toThrow(/adapter/);
    expect(() => parseSourceInput({ adapter: "google" })).toThrow(/entity/);
    expect(() => parseSourceInput({ adapter: "google", entity: "someone", config: [] })).toThrow(/config/);
    expect(() => parseSourceInput({ adapter: "google", entity: "someone", secret: "" })).toThrow(/secret/);
    expect(() => parseSourceInput({ adapter: "google", entity: "someone", enabled: "yes" })).toThrow(/enabled/);
  });
});

describe("parseSourcePatch", () => {
  it("accepts partial updates", () => {
    expect(parseSourcePatch({ enabled: false })).toEqual({ enabled: false });
    expect(parseSourcePatch({ config: {} })).toEqual({ config: {} });
    expect(parseSourcePatch({ secret: null })).toEqual({ secret: null });
  });

  it("requires at least one field and rejects malformed ones", () => {
    expect(() => parseSourcePatch({})).toThrow(BadInput);
    expect(() => parseSourcePatch({ enabled: 1 })).toThrow(/enabled/);
    expect(() => parseSourcePatch({ config: "x" })).toThrow(/config/);
    expect(() => parseSourcePatch({ secret: "" })).toThrow(/secret/);
  });
});

describe("isSourcesAdmin", () => {
  it("unset allowlist = any signed-in user; set allowlist = members only", () => {
    const user = { email: "a@b.c" };
    expect(isSourcesAdmin(user, {})).toBe(true);
    expect(isSourcesAdmin(null, {})).toBe(false);
    expect(isSourcesAdmin(user, { KOSHA_ADMIN_EMAILS: " admin@x.com , a@b.c " })).toBe(true);
    expect(isSourcesAdmin({ email: "other@x.com" }, { KOSHA_ADMIN_EMAILS: "admin@x.com" })).toBe(false);
    expect(isSourcesAdmin(user, { KOSHA_ADMIN_EMAILS: "ADMIN@X.COM" })).toBe(false); // distinct address, not a wildcard
    expect(isSourcesAdmin({ email: "ADMIN@X.COM" }, { KOSHA_ADMIN_EMAILS: "admin@x.com" })).toBe(true); // case-insensitive email
  });
});