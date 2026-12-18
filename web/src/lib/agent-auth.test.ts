import { describe, expect, it, vi } from "vitest";
import { requireAgent } from "./agent-auth";

vi.mock("./session", () => ({ getUser: vi.fn(async () => null) }));
vi.mock("./upload-token", () => ({
  resolveUploadToken: vi.fn(async (_pool: unknown, token: string) =>
    token === "kt_live_x" ? { userId: 7, entity: "arjun", email: "a@b.c" } : null),
}));

function headers(auth?: string) {
  return new Headers(auth ? { authorization: `Bearer ${auth}` } : {});
}

describe("requireAgent", () => {
  it("resolves a bearer token to entity + email", async () => {
    expect(await requireAgent(headers("kt_live_x"))).toEqual({ entity: "arjun", email: "a@b.c", viaToken: true });
  });

  it("falls back to session cookie", async () => {
    const { getUser } = await import("./session");
    (getUser as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ id: "u1", email: "a@b.c", name: "Arjun", entity: "Arjun" });
    expect(await requireAgent(headers(undefined))).toMatchObject({ entity: "Arjun", viaToken: false });
  });

  it("returns null with neither", async () => {
    const { getUser } = await import("./session");
    (getUser as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    expect(await requireAgent(new Headers())).toBeNull();
  });
});