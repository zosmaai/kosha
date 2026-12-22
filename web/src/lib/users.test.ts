import { describe, expect, it } from "vitest";
import { DuplicateUserError, UserInputError, createUser, validateNewUser } from "./users";

const opts = { allowedDomains: ["zosma.ai"], agentNames: ["pm-agent"] };

describe("validateNewUser", () => {
  it("lowercases the email and returns the entity as given", () => {
    expect(validateNewUser({ email: "Arjun@Zosma.ai", name: "Arjun", entity: "arjun" }, opts)).toEqual({
      email: "arjun@zosma.ai",
      name: "Arjun",
      entity: "arjun",
    });
  });

  it("rejects a malformed email", () => {
    expect(() => validateNewUser({ email: "nope", name: "X", entity: "x" }, opts)).toThrow(UserInputError);
    expect(() => validateNewUser({ email: "a@b@zosma.ai", name: "X", entity: "x" }, opts)).toThrow(UserInputError);
    expect(() => validateNewUser({ email: "a@zosma", name: "X", entity: "x" }, opts)).toThrow(UserInputError);
  });

  it("rejects an email outside the allowed domains", () => {
    expect(() => validateNewUser({ email: "x@evil.dev", name: "X", entity: "x" }, opts)).toThrow(
      /outside the allowed domains/,
    );
  });

  it("allows any domain when none is configured", () => {
    expect(validateNewUser({ email: "x@evil.dev", name: "X", entity: "x" }, { ...opts, allowedDomains: [] }).entity).toBe("x");
  });

  it("rejects a bad entity name and an agent name", () => {
    expect(() => validateNewUser({ email: "x@zosma.ai", name: "X", entity: "X Y" }, opts)).toThrow(UserInputError);
    expect(() => validateNewUser({ email: "x@zosma.ai", name: "X", entity: "PM-Agent" }, opts)).toThrow(
      /agent name/,
    );
  });
});

describe("createUser", () => {
  const row = { id: "u1", name: "X", email: "x@zosma.ai", entity: "x", createdAt: new Date(0) };

  it("inserts a verified user row", async () => {
    const seen: unknown[][] = [];
    const pool = {
      query: async (_sql: string, params: unknown[]) => {
        seen.push(params);
        return { rows: [row] };
      },
    };
    await createUser(pool as never, { email: "X@zosma.ai", name: "X", entity: "x" }, opts);
    // params are [id, name, email, emailVerified, entity, now]
    expect(seen[0][2]).toBe("x@zosma.ai");
    expect(seen[0][3]).toBe(true); // emailVerified
  });

  it("maps a unique violation to DuplicateUserError", async () => {
    const pool = {
      query: async () => {
        throw Object.assign(new Error("dup"), { code: "23505" });
      },
    };
    await expect(createUser(pool as never, { email: "x@zosma.ai", name: "X", entity: "x" }, opts)).rejects.toBeInstanceOf(
      DuplicateUserError,
    );
  });
});