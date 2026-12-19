import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { getUser } from "@/lib/session";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/session", () => ({ getUser: vi.fn() }));
vi.mock("@/lib/kosha", () => ({ koshaDeps: vi.fn(() => ({ db: {} })) }));
vi.mock("@kosha/secrets", () => ({
  setSecret: vi.fn(async () => {}),
  loadSecretsKey: vi.fn(() => Buffer.alloc(32)),
}));

const user = { id: "u1", name: "A", email: "a@b.c", entity: "arjun" };
const post = (body: unknown) =>
  new Request("http://localhost/api/secrets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const validKey = JSON.stringify({
  client_email: "sa@project.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
});

describe("secrets API admin gate + validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.KOSHA_ADMIN_EMAILS;
  });

  it("rejects unauthenticated callers with 401", async () => {
    vi.mocked(getUser).mockResolvedValue(null);
    expect((await POST(post({ name: "k", value: "v" }))).status).toBe(401);
  });

  it("rejects signed-in non-admins with 403 when the allowlist is set", async () => {
    vi.mocked(getUser).mockResolvedValue(user);
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    expect((await POST(post({ name: "k", value: "v" }))).status).toBe(403);
  });

  it("rejects bad names and empty values with 400", async () => {
    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(getUser).mockResolvedValue(user);
    expect((await POST(post({ name: "../etc", value: "v" }))).status).toBe(400);
    expect((await POST(post({ name: "has space", value: "v" }))).status).toBe(400);
    expect((await POST(post({ name: "k", value: "  " }))).status).toBe(400);
  });

  it("validates google-shaped keys like the CLI store-key heuristic", async () => {
    vi.mocked(getUser).mockResolvedValue(user);
    expect((await POST(post({ name: "google-sa", value: "not json" }))).status).toBe(400);
    const ok = await POST(post({ name: "google-sa", value: validKey }));
    expect(ok.status).toBe(201);
    const { setSecret } = await import("@kosha/secrets");
    expect(setSecret).toHaveBeenCalledWith(expect.anything(), expect.anything(), "google-sa", validKey);
  });

  it("stores plain (non-google) secrets verbatim — no trim, no key validation", async () => {
    vi.mocked(getUser).mockResolvedValue(user);
    const raw = "s3://bucket/creds\n"; // trailing whitespace is meaningful for opaque credentials
    expect((await POST(post({ name: "backup-dest", value: raw }))).status).toBe(201);
    const { setSecret } = await import("@kosha/secrets");
    expect(setSecret).toHaveBeenCalledWith(expect.anything(), expect.anything(), "backup-dest", raw);
  });
});
