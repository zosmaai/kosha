import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { requireAgent } from "@/lib/agent-auth";
import { redact } from "@kosha/redact";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/agent-auth", () => ({ requireAgent: vi.fn() }));
vi.mock("@/lib/kosha", () => ({ koshaDeps: vi.fn(() => ({ db: {}, embed: async () => [0.1] })) }));
vi.mock("@kosha/redact", () => ({ redact: vi.fn() }));

const agent = { entity: "drill", email: "drill@kosha.local", viaToken: true };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = () => POST(new Request("http://localhost/api/memories/x/redact", { method: "POST" }), ctx("m1"));

describe("redact API (Phase 9 / E3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.KOSHA_ADMIN_EMAILS;
    vi.mocked(requireAgent).mockResolvedValue(agent);
    vi.mocked(redact).mockResolvedValue({ tombstoneId: "t1" });
  });

  it("rejects anonymous callers", async () => {
    vi.mocked(requireAgent).mockResolvedValue(null);
    expect((await post()).status).toBe(401);
  });

  it("rejects non-admins with 403", async () => {
    process.env.KOSHA_ADMIN_EMAILS = "admin@x.com";
    expect((await post()).status).toBe(403);
    expect(redact).not.toHaveBeenCalled();
  });

  it("redacts and reports the tombstone", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, tombstoneId: "t1" });
    expect(redact).toHaveBeenCalledOnce();
  });

  it("404s when the memory is missing or already superseded", async () => {
    vi.mocked(redact).mockRejectedValue(new Error("memory not found or already superseded"));
    expect((await post()).status).toBe(404);
  });

  it("500s when redaction fails for another reason", async () => {
    vi.mocked(redact).mockRejectedValue(new Error("embed endpoint down"));
    expect((await post()).status).toBe(500);
  });
});