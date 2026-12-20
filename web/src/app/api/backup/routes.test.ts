import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST, PUT } from "./route";
import { requireAgent } from "@/lib/agent-auth";
import { sidecarConfigured, sidecarRequest } from "@/lib/backup-sidecar";
import { getSecret, loadSecretsKey, setSecret } from "@kosha/secrets";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/agent-auth", () => ({ requireAgent: vi.fn() }));
vi.mock("@/lib/kosha", () => ({ koshaDeps: vi.fn(() => ({ db: fakeDb, cfg: {} })) }));
vi.mock("@/lib/backup-sidecar", () => ({ sidecarConfigured: vi.fn(), sidecarRequest: vi.fn() }));
vi.mock("@kosha/secrets", () => ({ getSecret: vi.fn(), loadSecretsKey: vi.fn(), setSecret: vi.fn() }));

const dbCalls: { sql: string; params?: unknown[] }[] = [];
const fakeDb = {
  query: async (sql: string, params?: unknown[]) => {
    dbCalls.push({ sql, params });
    return [] as unknown[];
  },
  transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(fakeDb),
  close: async () => {},
};

const agent = { entity: "drill", email: "drill@kosha.local", viaToken: true };
const put = (body: unknown) =>
  new Request("http://localhost/api/backup", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("backup API (Phase 9 / E2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbCalls.length = 0;
    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(requireAgent).mockResolvedValue(agent);
    vi.mocked(loadSecretsKey).mockReturnValue(Buffer.from("a".repeat(64), "hex"));
    vi.mocked(getSecret).mockResolvedValue(undefined);
    vi.mocked(sidecarConfigured).mockReturnValue(true);
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: true, status: 200, body: [] });
  });

  it("GET rejects anonymous callers", async () => {
    vi.mocked(requireAgent).mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it("GET returns config, destination flag, and the sidecar list", async () => {
    vi.mocked(getSecret).mockResolvedValue("blob");
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: true, status: 200, body: [{ backup_name: "base_x" }] });
    const body = (await (await GET()).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ schedule: null, retention: null, destinationSet: true });
    expect(body.backups).toEqual([{ backup_name: "base_x" }]);
  });

  it("GET reports destinationSet false when no destination row exists", async () => {
    vi.mocked(getSecret).mockResolvedValue(undefined); // getSecret never returns null
    const body = (await (await GET()).json()) as Record<string, unknown>;
    expect(body.destinationSet).toBe(false);
  });

  it("GET degrades when the sidecar is unreachable — settings stay readable", async () => {
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: false, status: 0, body: null });
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.backups).toBeNull();
    expect(body.backupsError).toBe("sidecar unreachable");
  });

  it("GET reports destinationSet null when the secrets key is unset", async () => {
    vi.mocked(loadSecretsKey).mockImplementation(() => {
      throw new Error("KOSHA_SECRETS_KEY missing");
    });
    const body = (await (await GET()).json()) as Record<string, unknown>;
    expect(body.destinationSet).toBeNull();
  });

  it("PUT rejects non-admins with 403 when the allowlist is set", async () => {
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    const res = await PUT(put({ retention: 3 }));
    expect(res.status).toBe(403);
  });

  it("PUT rejects a bad cron with 400", async () => {
    const res = await PUT(put({ schedule: "daily" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("5-field cron") });
  });

  it("PUT rejects a bad retention with 400", async () => {
    expect((await PUT(put({ retention: 0 }))).status).toBe(400);
    expect((await PUT(put({ retention: 1.5 }))).status).toBe(400);
  });

  it("PUT rejects a malformed destination with 400", async () => {
    const res = await PUT(put({ destination: "not json" }));
    expect(res.status).toBe(400);
  });

  it("PUT rejects a malformed JSON body with 400", async () => {
    const res = await PUT(
      new Request("http://localhost/api/backup", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
    );
    expect(res.status).toBe(400);
  });

  it("admins save schedule + retention + destination", async () => {
    const res = await PUT(put({ schedule: "0 4 * * *", retention: 3, destination: '{"type":"file","prefix":"/backups/kosha"}' }));
    expect(res.status).toBe(200);
    const inserts = dbCalls.filter((c) => c.sql.includes("INSERT INTO settings"));
    expect(inserts.map((c) => c.params?.[0])).toEqual(["backup.schedule", "backup.retention"]);
    expect(vi.mocked(setSecret)).toHaveBeenCalledWith(
      fakeDb,
      expect.any(Buffer),
      "backup.destination",
      '{"type":"file","prefix":"/backups/kosha"}',
    );
  });

  it("PUT schedule null deletes the row", async () => {
    await PUT(put({ schedule: null }));
    const del = dbCalls.find((c) => c.sql.includes("DELETE FROM settings"));
    expect(del?.params).toEqual(["backup.schedule"]);
  });

  it("POST triggers a backup through the sidecar", async () => {
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: true, status: 200, body: { ok: true } });
    const res = await POST();
    expect(res.status).toBe(200);
    expect(sidecarRequest).toHaveBeenCalledWith("POST", "/backups");
  });

  it("POST answers 503 when the sidecar token is unset", async () => {
    vi.mocked(sidecarConfigured).mockReturnValue(false);
    expect((await POST()).status).toBe(503);
  });

  it("POST forwards a sidecar failure status", async () => {
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: false, status: 502, body: { error: "wal-g push exited 1" } });
    const res = await POST();
    expect(res.status).toBe(502);
  });
});