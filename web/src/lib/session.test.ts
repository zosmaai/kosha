import { describe, expect, it } from "vitest";
import { getUser } from "./session";

const headers = new Headers();

describe("getUser", () => {
  it("returns null without a session", async () => {
    expect(await getUser(headers, { getSession: async () => null })).toBeNull();
  });

  it("maps a session to the user's entity", async () => {
    const api = {
      getSession: async () => ({ user: { id: "u1", name: "A", email: "a@zosma.ai", entity: "arjun" } }),
    };
    expect(await getUser(headers, api)).toEqual({ id: "u1", name: "A", email: "a@zosma.ai", entity: "arjun" });
  });

  it("returns null when the row has no entity", async () => {
    const api = { getSession: async () => ({ user: { id: "u1", name: "A", email: "a@zosma.ai" } }) };
    expect(await getUser(headers, api)).toBeNull();
  });
});