import { describe, expect, it } from "vitest";
import { isAdmin } from "./admin";

const user = { email: "a@b.c" };

describe("isAdmin", () => {
  it("rejects anonymous callers", () => {
    expect(isAdmin(null)).toBe(false);
  });

  it("checks the comma-separated allowlist case-insensitively", () => {
    const env = { KOSHA_ADMIN_EMAILS: "admin@x.com, ops@y.z " };
    expect(isAdmin({ email: "Admin@X.com" }, env)).toBe(true);
    expect(isAdmin({ email: "ops@y.z" }, env)).toBe(true);
    expect(isAdmin({ email: "a@b.c" }, env)).toBe(false);
  });

  it("allows any signed-in user when the allowlist is unset", () => {
    expect(isAdmin(user, {})).toBe(true);
    expect(isAdmin(user, { KOSHA_ADMIN_EMAILS: "" })).toBe(true);
  });
});