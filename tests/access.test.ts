import { describe, expect, it } from "vitest";
import { strictIsAdmin, visibilityClause } from "../src/access";

describe("visibilityClause", () => {
  it("is empty when scope is absent or gating is off", () => {
    expect(visibilityClause(undefined, "e", 2)).toEqual({ sql: "", params: [] });
    expect(visibilityClause({ gated: false, callerEntity: "arjun", isAdmin: false }, "e", 2)).toEqual({
      sql: "",
      params: [],
    });
  });

  it("emits the alias-aware predicate with caller and admin params", () => {
    const scope = { gated: true, callerEntity: "dev-1", isAdmin: false };
    expect(visibilityClause(scope, "e", 4)).toEqual({
      sql: "(e.visibility = 'public' OR e.name = $4 OR $5::boolean)",
      params: ["dev-1", false],
    });
  });
});

describe("strictIsAdmin", () => {
  it("fails closed when the list is unset or empty", () => {
    expect(strictIsAdmin("arjun@zosma.ai", "")).toBe(false);
    expect(strictIsAdmin("arjun@zosma.ai", "  ")).toBe(false);
  });

  it("matches case-insensitively and trims", () => {
    expect(strictIsAdmin("Arjun@Zosma.ai", " other@x.com, arjun@zosma.ai ")).toBe(true);
    expect(strictIsAdmin("dev@zosma.ai", "arjun@zosma.ai")).toBe(false);
    expect(strictIsAdmin(undefined, "arjun@zosma.ai")).toBe(false);
  });
});
