import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { requireAgent } from "@/lib/agent-auth";
import { sidecarConfigured, sidecarRequest } from "@/lib/backup-sidecar";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/agent-auth", () => ({ requireAgent: vi.fn() }));
vi.mock("@/lib/backup-sidecar", () => ({ sidecarConfigured: vi.fn(), sidecarRequest: vi.fn() }));

const agent = { entity: "drill", email: "drill@kosha.local", viaToken: true };
const post = (body?: unknown) =>
  new Request("http://localhost/api/backup/restore", {
    method: "POST",
    ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });

describe("backup restore API (Phase 9 / E2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(requireAgent).mockResolvedValue(agent);
    vi.mocked(sidecarConfigured).mockReturnValue(true);
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: true, status: 200, body: { backup: "base_x", staged: 3 } });
  });

  it("rejects anonymous callers", async () => {
    vi.mocked(requireAgent).mockResolvedValue(null);
    expect((await POST(post({}))).status).toBe(401);
  });

  it("rejects non-admins with 403", async () => {
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    expect((await POST(post({}))).status).toBe(403);
  });

  it("answers 503 when the sidecar token is unset", async () => {
    vi.mocked(sidecarConfigured).mockReturnValue(false);
    expect((await POST(post({}))).status).toBe(503);
  });

  it("rejects a non-JSON or non-object body with 400", async () => {
    expect((await POST(new Request("http://localhost/api/backup/restore", { method: "POST", body: "nope" }))).status).toBe(400);
    expect((await POST(post([1]))).status).toBe(400);
  });

  it("rejects a bad recoveryTargetTime with 400", async () => {
    expect((await POST(post({ recoveryTargetTime: "yesterday" }))).status).toBe(400);
  });

  it("forwards the target to the sidecar and returns the staging result + runbook note", async () => {
    const res = await POST(post({ recoveryTargetTime: "2026-12-20T03:00:00Z" }));
    expect(res.status).toBe(200);
    expect(sidecarRequest).toHaveBeenCalledWith("POST", "/restore", { recoveryTargetTime: "2026-12-20T03:00:00Z" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.backup).toBe("base_x");
    expect(body.staged).toBe(3);
    expect(String(body.note)).toContain("db-restore");
  });

  it("forwards a sidecar staging failure", async () => {
    vi.mocked(sidecarRequest).mockResolvedValue({ ok: false, status: 400, body: { error: "recoveryTargetTime must be an ISO timestamp" } });
    const res = await POST(post({ recoveryTargetTime: "2026-12-20T03:00:00Z" }));
    expect(res.status).toBe(400);
  });
});