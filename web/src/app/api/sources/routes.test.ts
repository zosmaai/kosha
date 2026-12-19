import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { PATCH } from "./[id]/route";
import { getUser } from "@/lib/session";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/session", () => ({ getUser: vi.fn() }));
vi.mock("@/lib/kosha", () => ({ koshaDeps: vi.fn() }));

const user = { id: "u1", name: "A", email: "a@b.c", entity: "arjun" };
const post = (body: unknown) =>
  new Request("http://localhost/api/sources", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const patch = (body: unknown) =>
  new Request("http://localhost/api/sources/s1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const ctx = { params: Promise.resolve({ id: "s1" }) };

describe("sources API admin gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.KOSHA_ADMIN_EMAILS;
  });

  it("POST and PATCH reject unauthenticated callers with 401", async () => {
    vi.mocked(getUser).mockResolvedValue(null);
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    expect((await POST(post({}))).status).toBe(401);
    expect((await PATCH(patch({}), ctx)).status).toBe(401);
  });

  it("POST and PATCH reject signed-in non-admins with 403 when the allowlist is set", async () => {
    vi.mocked(getUser).mockResolvedValue(user);
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    expect((await POST(post({}))).status).toBe(403);
    const res = await PATCH(patch({}), ctx);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("KOSHA_ADMIN_EMAILS") });
  });

  it("admins (case-insensitive), and any signed-in user when unset, pass the gate", async () => {
    vi.mocked(getUser).mockResolvedValue({ ...user, email: "Admin@X.com" });
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    // Past the gate they hit body validation (empty object = missing adapter / nothing to update), not 403.
    expect((await POST(post({}))).status).toBe(400);
    expect((await PATCH(patch({}), ctx)).status).toBe(400);

    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(getUser).mockResolvedValue(user);
    expect((await POST(post({}))).status).toBe(400);
    expect((await PATCH(patch({}), ctx)).status).toBe(400);
  });
});
