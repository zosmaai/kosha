import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PUT } from "./route";
import { getUser } from "@/lib/session";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/session", () => ({ getUser: vi.fn() }));
vi.mock("@/lib/kosha", () => ({
  koshaDeps: vi.fn(() => ({
    db: {},
    cfg: { recallMinScore: 2, recallFusionWeights: [1, 1], recallRerank: undefined, decisionEndpoint: undefined },
  })),
}));
vi.mock("@kosha/settings", () => ({
  // web/src/lib/settings.ts iterates SETTING_KEYS — mock must export it too.
  SETTING_KEYS: ["recallMinScore", "recallFusionWeights", "recallRerank", "decisionEndpoint", "accessControl"],
  getSettings: vi.fn(async () => ({})),
  setSettings: vi.fn(async () => {}),
  deleteSetting: vi.fn(async () => {}),
}));

const user = { id: "u1", name: "A", email: "a@b.c", entity: "arjun" };
const put = (body: unknown) =>
  new Request("http://localhost/api/settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("settings API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.KOSHA_ADMIN_EMAILS;
  });

  it("GET rejects anonymous callers", async () => {
    vi.mocked(getUser).mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it("PUT rejects signed-in non-admins with 403 when the allowlist is set", async () => {
    vi.mocked(getUser).mockResolvedValue(user);
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    const res = await PUT(put({ recallMinScore: 3 }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("KOSHA_ADMIN_EMAILS") });
  });

  it("admins save validated values; null reverts a key", async () => {
    vi.mocked(getUser).mockResolvedValue({ ...user, email: "Admin@X.com" });
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    const res = await PUT(put({ recallMinScore: 3, recallRerank: null }));
    expect(res.status).toBe(200);
    const { setSettings, deleteSetting } = await import("@kosha/settings");
    expect(setSettings).toHaveBeenCalledWith(expect.anything(), { recallMinScore: 3 });
    expect(deleteSetting).toHaveBeenCalledWith(expect.anything(), "recallRerank");
  });

  it("accessControl needs a STRICT admin even when fail-open isAdmin passes", async () => {
    // KOSHA_ADMIN_EMAILS unset: isAdmin lets any signed-in user through, but
    // the governance key must still 403 (strict check: unset = no admins).
    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(getUser).mockResolvedValue(user);
    expect((await PUT(put({ accessControl: true }))).status).toBe(403);
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    vi.mocked(getUser).mockResolvedValue({ ...user, email: "admin@x.com" });
    const res = await PUT(put({ accessControl: true }));
    expect(res.status).toBe(200);
    const { setSettings } = await import("@kosha/settings");
    expect(setSettings).toHaveBeenCalledWith(expect.anything(), { accessControl: true });
  });

  it("rejects bad values and empty patches with 400", async () => {
    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(getUser).mockResolvedValue(user);
    expect((await PUT(put({ recallMinScore: 99 }))).status).toBe(400);
    expect((await PUT(put({ recallRerank: "yes" }))).status).toBe(400);
    expect((await PUT(put({ nope: 1 }))).status).toBe(400);
    expect((await PUT(put({}))).status).toBe(400);
  });
});
