import { describe, expect, it } from "vitest";
import { accessTokenClaims, ClaimsError, callerFromClaims, entityClaim, rememberTarget } from "./mcp-claims";

describe("entityClaim", () => {
  it("returns the entity", () => {
    expect(entityClaim({ entity: "arjun" })).toBe("arjun");
  });

  it("throws when the user has no entity", () => {
    expect(() => entityClaim({})).toThrow(ClaimsError);
  });

  it("throws on a blank entity", () => {
    expect(() => entityClaim({ entity: "   " })).toThrow(ClaimsError);
  });
});

describe("accessTokenClaims", () => {
  it("stamps the entity and the email", () => {
    expect(accessTokenClaims({ entity: "arjun", email: "arjun@zosma.ai" })).toEqual({
      entity: "arjun",
      email: "arjun@zosma.ai",
    });
  });

  it("omits the email when the user has none", () => {
    expect(accessTokenClaims({ entity: "pm-agent" })).toEqual({ entity: "pm-agent" });
  });

  it("fails closed without an entity", () => {
    expect(() => accessTokenClaims({ email: "x@zosma.ai" })).toThrow(ClaimsError);
  });
});

describe("callerFromClaims", () => {
  it("maps subject and entity", () => {
    expect(callerFromClaims({ sub: "u1", entity: "arjun" })).toEqual({ userId: "u1", entity: "arjun" });
  });

  it("throws when the claims are missing", () => {
    expect(() => callerFromClaims(undefined)).toThrow(ClaimsError);
  });

  it("throws when the subject is missing", () => {
    expect(() => callerFromClaims({ entity: "arjun" })).toThrow(ClaimsError);
  });

  it("throws when the entity is missing", () => {
    expect(() => callerFromClaims({ sub: "u1" })).toThrow(ClaimsError);
  });

  it("carries the email claim", () => {
    expect(callerFromClaims({ sub: "u1", entity: "arjun", email: "arjun@zosma.ai" }).email).toBe("arjun@zosma.ai");
  });
});

describe("rememberTarget", () => {
  it("defaults the subject to the caller", () => {
    expect(rememberTarget({ userId: "u1", entity: "arjun" }, undefined)).toEqual({
      entity: "arjun",
      provenanceBy: "arjun",
    });
  });

  it("keeps a subject distinct from the writer", () => {
    expect(rememberTarget({ userId: "u1", entity: "arjun" }, "pm-agent")).toEqual({
      entity: "pm-agent",
      provenanceBy: "arjun",
    });
  });
});